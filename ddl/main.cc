// Built in the pinned emulator workspace. One statement and one layer per process.
#include <signal.h>
#include <sys/resource.h>
#include <unistd.h>

#include <cstdio>
#include <iostream>
#include <iterator>
#include <memory>
#include <string>

#include "absl/strings/escaping.h"
#include "google/protobuf/text_format.h"
#include "backend/schema/parser/ddl_parser.h"
#include "backend/schema/parser/DDLParser.h"
#include "backend/schema/parser/DDLParserTokenManager.h"
#include "backend/schema/parser/DDLParserTree.h"
#include "backend/schema/parser/DDLParserTreeConstants.h"
#include "backend/schema/parser/ddl_char_stream.h"

namespace {
using namespace google::spanner::emulator::backend::ddl;

// The generated default handler writes SQL fragments to stderr. Count
// failures here and use the emulator's own diagnostic for rejected input.
class Errors final : public ErrorHandler {
 public:
  void handleUnexpectedToken(int, const JJString&, Token*, DDLParser*) override {
    ++error_count;
  }
  void handleParseError(Token*, Token*, const JJSimpleString&, DDLParser*) override {
    ++error_count;
  }
  void handleOtherError(const JJString&, DDLParser*) override { ++error_count; }
};

void Tree(SimpleNode* node, int level, int input_size) {
  // The root consumes EOF, whose JavaCC offset can point to the start
  // of the last token. Use the end of input for this node only.
  int end = level == 0 ? input_size : node->absolute_end_column();
  std::cout << std::string(level * 2, ' ') << jjtNodeName[node->getId()]
            << " [" << node->absolute_begin_column() << ":"
            << end << ") "
            << absl::CEscape(node->image()) << '\n';
  for (int i = 0; i < node->jjtGetNumChildren(); ++i) {
    Tree(static_cast<SimpleNode*>(node->jjtGetChild(i)), level + 1, input_size);
  }
}

void Inspect(const std::string& mode, const std::string& sql) {
  if (mode == "spanner_ddl_proto") {
    DDLStatement result;
    auto status = ParseDDLStatement(sql, &result);
    if (!status.ok()) {
      std::cout << "ERROR: " << absl::CEscape(status.message()) << '\n';
      return;
    }
    std::string text;
    if (!google::protobuf::TextFormat::PrintToString(result, &text)) {
      std::cout << "ERROR: Cannot render DDLStatement\n";
      return;
    }
    std::cout << text << "OK\n";
    return;
  }
  if (sql.empty()) {
    std::cout << "ERROR: Empty DDL statement\n";
    return;
  }
  DDLCharStream stream(sql);
  DDLParserTokenManager tokens(&stream);
  if (mode == "spanner_ddl_lex") {
    for (;;) {
      std::unique_ptr<Token> token(tokens.getNextToken());
      if (token->kind == _EOF) break;
      const int begin = token->absolute_begin_offset();
      std::cout << begin << ':' << begin + token->length() << '\t'
                << tokenImage[token->kind] << '\t' << absl::CEscape(token->image)
                << '\t' << absl::BytesToHexString(token->image) << '\n';
    }
  } else {
    DDLParser parser(&tokens);
    parser.setErrorHandler(new Errors);  // Owned by JavaCC.
    SimpleNode* root = parser.ParseDDL();
    if (!root) {
      // Use the emulator's diagnostic, but never run the proto visitor on
      // a successful parse here: it can reject a syntactically valid tree.
      DDLStatement ignored;
      auto status = ParseDDLStatement(sql, &ignored);
      std::cout << "ERROR: " << absl::CEscape(status.message()) << '\n';
      return;
    }
    Tree(root, 0, sql.size());
  }
  std::cout << "OK\n";
}
}  // namespace

int main(int argc, char** argv) {
  if (argc != 2) return 2;
  // An ignored or blocked SIGALRM can survive exec. Restore the limits'
  // signals here, without changing the caller's signal state.
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGALRM);
  sigaddset(&signals, SIGXFSZ);
  if (signal(SIGALRM, SIG_DFL) == SIG_ERR ||
      signal(SIGXFSZ, SIG_DFL) == SIG_ERR ||
      sigprocmask(SIG_UNBLOCK, &signals, nullptr) != 0) return 2;
  alarm(10);
  constexpr rlim_t limit = 16 * 1024 * 1024;
  rlimit size;
  if (getrlimit(RLIMIT_FSIZE, &size) != 0) return 2;
  if (size.rlim_cur > limit) {
    size.rlim_cur = limit;
    if (setrlimit(RLIMIT_FSIZE, &size) != 0) return 2;
  }
  const std::string mode(argv[1]);
  if (mode != "spanner_ddl_lex" && mode != "spanner_ddl_parse" &&
      mode != "spanner_ddl_proto") return 2;
  std::string sql(std::istreambuf_iterator<char>(std::cin), {});
  Inspect(mode, sql);
  // Check for write errors that surface only on the final flush.
  std::cout.flush();
  return std::cout.good() && !std::ferror(stdout) ? 0 : 1;
}
