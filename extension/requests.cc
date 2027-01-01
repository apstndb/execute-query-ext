#include "eqext/lexer.h"

#include <istream>
#include <ostream>
#include <string>

#include "absl/strings/escaping.h"
#include "googlesql/public/json_value.h"

namespace eqext {
namespace {
// Bound memory before decoding, not just after getline has allocated the line.
constexpr size_t kMaxSql = 1024 * 1024;
constexpr size_t kMaxFrame = 2 * kMaxSql;  // Room for base64, ID and JSON framing.

bool Decode(const std::string& line, std::string* id, std::string* sql) {
  googlesql::JSONParsingOptions options;
  options.max_nesting = 1;
  auto value = googlesql::JSONValue::ParseJSONString(line, options);
  if (!value.ok()) return false;
  auto obj = value->GetConstRef();
  if (!obj.IsObject()) return false;
  // JSONValue keeps only the first occurrence of a key. In this validated
  // flat object, a second unquoted comma means an extra member, even if
  // the duplicate key was spelled with a Unicode escape. Don't echo its ID.
  bool quoted = false;
  int separators = 0;
  for (size_t i = 0; i < line.size(); ++i) {
    if (line[i] == '\\') {
      ++i;
    } else if (line[i] == '"') {
      quoted = !quoted;
    } else if (!quoted && line[i] == ',' && ++separators > 1) {
      return false;
    }
  }
  auto key = obj.GetMemberIfExists("id");
  if (!key || !key->IsString() || key->GetStringRef().size() > 256) return false;
  *id = key->ToString();
  auto data = obj.GetMemberIfExists("sql_base64");
  if (!data || !data->IsString() || obj.GetMembers().size() != 2) return false;
  const auto& encoded = data->GetStringRef();
  return absl::Base64Unescape(encoded, sql) && sql->size() <= kMaxSql &&
         absl::Base64Escape(*sql) == encoded;
}
}  // namespace

absl::Status ReadRequests(std::istream& in, std::ostream& out,
                          const std::function<absl::Status(absl::string_view)>& inspect) {
  std::string line;
  size_t frame = 0;
  while (in.peek() != std::istream::traits_type::eof()) {
    line.clear();
    char c;
    while (in.get(c) && c != '\n') {
      if (line.size() <= kMaxFrame) line += c;
    }
    if (in.bad()) return absl::InternalError("Cannot read request");
    std::string id = "null", sql;
    bool valid = line.size() <= kMaxFrame && Decode(line, &id, &sql);
    ++frame;
    if (valid) {
      out << "{\"frame\":" << frame << ",\"id\":" << id << ",\"event\":\"begin\"}\n";
      auto status = inspect(sql);
      if (!status.ok()) return status;
    }
    out << "{\"frame\":" << frame << ",\"id\":" << id << ",\"event\":\"end\"";
    if (!valid) out << ",\"error\":\"invalid_request\"";
    out << "}\n" << std::flush;
    if (!out) return absl::InternalError("Cannot write response");
  }
  return in.bad() ? absl::InternalError("Cannot read requests") : absl::OkStatus();
}
}  // namespace eqext
