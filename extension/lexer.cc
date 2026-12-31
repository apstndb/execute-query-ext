#include "eqext/lexer.h"

#include <algorithm>
#include <memory>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "absl/strings/escaping.h"
#include "absl/strings/str_split.h"
#include "eqext/lex_observer.h"
#include "googlesql/parser/lookahead_transformer.h"
#include "googlesql/parser/macros/token_provider.h"
#include "googlesql/parser/parser.h"
#include "googlesql/parser/tm_lexer.h"
#include "googlesql/parser/tm_token.h"
#include "googlesql/parser/tokenizer.h"
#include "googlesql/public/parse_resume_location.h"
#include "googlesql/public/parse_tokens.h"

namespace eqext {
namespace {
namespace gp = googlesql::parser;
using Token = gp::Token;
using Mode = gp::ParserMode;
using std::string;
using absl::string_view;

constexpr string_view kStages[] = {
    "raw", "stream", "provider", "tokenizer", "statement",
    "standalone_provider", "keep", "public", "public_comments", "image",
    "attached"};

// JSON string with ASCII output. Images are C-escaped before quoting; hex is
// the lossless representation even for byte sequences that are not UTF-8.
string Json(string_view value) {
  string out = "\"";
  for (unsigned char c : value) {
    if (c < 32 || c >= 127) {
      out += "\\u00";
      out += absl::BytesToHexString(string(1, c));
    } else {
      if (c == '"' || c == '\\') out += '\\';
      out += c;
    }
  }
  return out + '"';
}

struct Dump {
  string_view sql;
  string_view stage;
  bool json;
  bool ranges;
  std::ostream& out;

  void Print(int start, int end, string_view kind, string_view bytes) {
    if (!out) return;
    if (json) {
      out << "{\"stage\":" << Json(stage) << ",\"kind\":" << Json(kind)
          << ",\"start\":" << start << ",\"end\":" << end;
      if (!ranges) {
        out << ",\"image\":" << Json(absl::CEscape(bytes))
            << ",\"hex\":" << Json(absl::BytesToHexString(bytes));
      }
      out << "}\n";
    } else {
      out << start << ':' << end << '\t' << kind << '\t' << absl::CEscape(bytes)
          << '\t' << absl::BytesToHexString(bytes) << '\n';
    }
  }

  void Emit(Token token, int a, int b) {
    std::ostringstream name;
    name << token;
    Print(a, b, name.str(), a >= 0 && b >= a && size_t(b) <= sql.size()
                               ? sql.substr(a, b - a) : string_view());
  }

  void Emit(Token token, const googlesql::ParseLocationRange& span) {
    Emit(token, span.start().GetByteOffset(), span.end().GetByteOffset());
  }

  template <class Stream>
  absl::Status Read(Stream& stream) {
    for (size_t i = 0; i <= sql.size() + 2; ++i) {
      auto t = stream.GetNextToken();
      if (!t.ok()) return t.status();
      Emit(t->kind, t->location);
      if (t->kind == Token::EOI) return absl::OkStatus();
    }
    return absl::InternalError("Token stream did not terminate");
  }

  absl::Status Public(const googlesql::LanguageOptions& language) {
    auto loc = googlesql::ParseResumeLocation::FromStringView(sql);
    googlesql::ParseTokenOptions options;
    options.language_options = language;
    options.include_comments = stage == "public_comments";
    std::vector<googlesql::ParseToken> tokens;
    auto status = googlesql::GetParseTokens(options, &loc, &tokens);
    constexpr string_view names[] = {"KEYWORD", "IDENTIFIER", "IDENTIFIER_OR_KEYWORD",
                                     "VALUE", "COMMENT", "END_OF_INPUT"};
    string image;
    int last = -1;
    for (const auto& t : tokens) {
      auto loc = t.GetLocationRange();
      int a = loc.start().GetByteOffset(), b = loc.end().GetByteOffset();
      if (stage != "image") {
        if (static_cast<size_t>(t.kind()) >= std::size(names)) {
          return absl::InternalError("Unrecognized ParseToken kind");
        }
        Print(a, b, names[t.kind()], t.GetImage());
      } else if (!ranges && !t.IsEndOfInput()) {
        if (last >= 0 && a != last) image += ' ';
        image.append(t.GetImage());
        last = b;
      }
    }
    if (!ranges && stage == "image" && status.ok()) {
      if (json) out << "{\"stage\":\"image\",\"sql_escaped\":" << Json(absl::CEscape(image))
                    << ",\"hex\":" << Json(absl::BytesToHexString(image)) << "}\n";
      else out << absl::CEscape(image) << '\n';
    }
    return status;
  }

  absl::Status Run(const googlesql::LanguageOptions& language, Input input) {
    if (stage == "raw") {
      gp::Lexer lexer(sql);
      for (size_t i = 0; i <= sql.size() + 1; ++i) {
        auto k = lexer.Next();
        Emit(k, lexer.LastTokenLocation());
        if (k == Token::EOI) return absl::OkStatus();
        if (k == Token::INVALID_TOKEN) return absl::InvalidArgumentError("INVALID_TOKEN");
      }
      return absl::InternalError("Raw lexer did not terminate");
    }
    if (stage == "public" || stage == "public_comments" || stage == "image")
      return Public(language);
    if (stage == "attached") {
      Observer trace(this, [](void* self, int a, int b, int k) {
        static_cast<Dump*>(self)->Emit(static_cast<Token>(k), a, b);
      });
      std::unique_ptr<googlesql::ParserOutput> parsed;
      googlesql::ParserOptions options(language);
      if (input == Input::Expression)
        return googlesql::ParseExpression(sql, options, &parsed);
      if (input == Input::Script)
        return googlesql::ParseScript(sql, options, googlesql::ErrorMessageOptions{}, &parsed);
      return googlesql::ParseStatement(sql, options, &parsed);
    }
    gp::GoogleSqlTokenizer stream("", sql, 0);
    if (stage == "stream") return Read(stream);
    gp::macros::TokenProvider provider("", sql, 0, std::nullopt, 0);
    if (stage == "provider") return Read(provider);
    const auto mode = stage == "tokenizer" ? Mode::kTokenizer :
                      stage == "keep" ? Mode::kTokenizerPreserveComments : Mode::kStatement;
    auto lt = stage == "keep" || stage == "standalone_provider"
        ? gp::LookaheadTransformer::Create(mode, language, &provider)
        : gp::LookaheadTransformer::Create(mode, language, &stream);
    if (!lt.ok()) return lt.status();
    return Read(*lt.value());
  }
};
}  // namespace

absl::Status SetReservations(string_view policy, googlesql::LanguageOptions* language) {
  const std::vector<string_view> parts = absl::StrSplit(policy, ',');
  if (parts.empty() || (parts[0] != "ALL" && parts[0] != "NONE")) {
    return absl::InvalidArgumentError("--reserved_keywords must start with ALL or NONE");
  }
  language->EnableAllReservableKeywords(parts[0] == "ALL");
  for (size_t i = 1; i < parts.size(); ++i) {
    const auto part = parts[i];
    if (part.size() < 2 || (part.front() != '+' && part.front() != '-')) {
      return absl::InvalidArgumentError("Expected +NAME or -NAME in --reserved_keywords");
    }
    auto status = language->EnableReservableKeyword(part.substr(1), part.front() == '+');
    if (!status.ok()) return status;
  }
  return absl::OkStatus();
}

string LanguageJson(googlesql::LanguageOptions language) {
  // ExecuteQuery applies this implication just before inspecting the input.
  if (language.LanguageFeatureEnabled(googlesql::FEATURE_PIPES)) {
    language.EnableLanguageFeature(googlesql::FEATURE_STATEMENT_WITH_PIPE_OPERATORS);
  }
  std::vector<string_view> reserved;
  for (const auto& name : language.GetReservableKeywords()) {
    if (language.IsReservedKeyword(name)) reserved.push_back(name);
  }
  std::sort(reserved.begin(), reserved.end());
  std::ostringstream out;
  out << "{\"reserved_keywords\":[";
  for (size_t i = 0; i < reserved.size(); ++i) {
    if (i) out << ',';
    out << Json(reserved[i]);
  }
  out << "],\"enabled_language_features\":[";
  const auto features = language.GetEnabledLanguageFeaturesAsString();
  bool first = true;
  for (string_view name : absl::StrSplit(features, ", ", absl::SkipEmpty())) {
    if (!first) out << ',';
    out << Json(name);
    first = false;
  }
  out << "]}";
  return out.str();
}

absl::Status Inspect(string_view sql, const googlesql::LanguageOptions& language,
                     Input input, string_view stages, std::ostream* json_out, bool ranges,
                     std::vector<Stage>* results) {
  std::vector<string_view> selected;
  if (stages == "all") selected.assign(std::begin(kStages), std::end(kStages));
  else selected = absl::StrSplit(stages, ',');
  for (auto name : selected) {
    if (std::find(std::begin(kStages), std::end(kStages), name) == std::end(kStages))
      return absl::InvalidArgumentError("Invalid --lexer_stage: " + string(name));
  }
  for (auto name : selected) {
    std::ostringstream text;
    Dump d{sql, name, json_out != nullptr, ranges, json_out ? *json_out : text};
    auto status = d.Run(language, input);
    if (json_out) {
      if (!*json_out) return absl::InternalError("Cannot write lexer JSON Lines");
      d.out << "{\"stage\":" << Json(name) << ",\"ok\":" << (status.ok() ? "true" : "false");
      if (!ranges) d.out << ",\"error\":" << Json(absl::CEscape(status.message()));
      d.out << "}\n";
    } else {
      text << (status.ok() ? "OK" : "ERROR: " + absl::CEscape(status.message()));
      results->push_back({string(name), text.str()});
    }
  }
  if (json_out && !json_out->flush()) {
    return absl::InternalError("Cannot write lexer JSON Lines");
  }
  return absl::OkStatus();
}
}  // namespace eqext
