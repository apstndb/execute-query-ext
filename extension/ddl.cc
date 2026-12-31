#include "eqext/lexer.h"

#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif

#include <cerrno>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>

#include "googlesql/public/json_value.h"

extern char** environ;

namespace eqext {
namespace {
std::string InspectorPath() {
  // Resolve symlinked installations without trusting PATH or the working directory.
  std::error_code ec;
#ifdef __APPLE__
  uint32_t size = 0;
  _NSGetExecutablePath(nullptr, &size);
  std::string exe(size, '\0');
  if (_NSGetExecutablePath(exe.data(), &size) != 0) return {};
#else
  const std::string exe = "/proc/self/exe";
#endif
  auto path = std::filesystem::canonical(exe.c_str(), ec);
  return ec ? "" : (path.parent_path() / "spanner_ddl_inspector").string();
}

struct SpawnFiles {
  posix_spawn_file_actions_t actions;
  int error = posix_spawn_file_actions_init(&actions);
  ~SpawnFiles() {
    if (!error) posix_spawn_file_actions_destroy(&actions);
  }
};
}  // namespace

absl::Status InspectDDL(absl::string_view sql, const std::string& stage, std::string* text,
                        bool summary) {
  if (sql.size() > 1024 * 1024) {
    return absl::InvalidArgumentError("DDL inspection supports at most 1 MiB");
  }
  // Anonymous streams avoid pipe deadlocks and keep SQL out of argv. Each
  // request gets its own process so JavaCC state and libraries are isolated.
  using File = std::unique_ptr<FILE, decltype(&std::fclose)>;
  File input(std::tmpfile(), std::fclose), output(std::tmpfile(), std::fclose);
  if (!input || !output || std::fwrite(sql.data(), 1, sql.size(), input.get()) != sql.size() ||
      std::fseek(input.get(), 0, SEEK_SET)) {
    return absl::InternalError("Cannot prepare DDL inspector streams");
  }
  SpawnFiles files;
  if (files.error ||
      posix_spawn_file_actions_adddup2(&files.actions, fileno(input.get()), STDIN_FILENO) ||
      posix_spawn_file_actions_adddup2(&files.actions, fileno(output.get()), STDOUT_FILENO)) {
    return absl::InternalError("Cannot configure DDL inspector");
  }
  std::string path = InspectorPath();
  std::string mode = stage;
  char flag[] = "--summary";
  char* args[] = {path.data(), mode.data(), summary ? flag : nullptr, nullptr};
  pid_t pid;
  if (path.empty() || posix_spawn(&pid, path.c_str(), &files.actions, nullptr, args, environ)) {
    return absl::FailedPreconditionError(
        "Cannot launch spanner_ddl_inspector next to execute_query_ext");
  }
  int status;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) return absl::InternalError("Cannot wait for DDL inspector");
  }
  if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    return absl::InternalError("DDL inspector failed or exceeded its resource limit");
  }
  FILE* out = output.get();
  if (std::fseek(out, 0, SEEK_END)) return absl::InternalError("Cannot seek DDL trace");
  const long size = std::ftell(out);
  if (size <= 0 || size > 16 * 1024 * 1024) {
    return absl::InternalError("Empty or oversized DDL trace");
  }
  std::rewind(out);
  text->resize(size);
  if (std::fread(text->data(), 1, size, out) != size_t(size)) {
    return absl::InternalError("Incomplete DDL trace");
  }
  // Only a complete status line terminates a trace. An ERROR diagnostic
  // is a valid inspection result, not a failure of the helper.
  if (text->back() != '\n') return absl::InternalError("Incomplete DDL trace");
  text->pop_back();
  if (summary) {
    auto value = googlesql::JSONValue::ParseJSONString(*text);
    if (value.ok() && value->GetConstRef().IsObject()) {
      auto obj = value->GetConstRef();
      auto name = obj.GetMemberIfExists("stage");
      auto ok = obj.GetMemberIfExists("ok");
      if (name && name->IsString() && name->GetStringRef() == stage && ok && ok->IsBoolean()) {
        *text = obj.ToString();
        return absl::OkStatus();
      }
    }
    return absl::InternalError("Invalid DDL outcome");
  }
  const auto last = text->rfind('\n');
  const absl::string_view result(*text);
  const auto status_line = last == std::string::npos ? result : result.substr(last + 1);
  if (status_line != "OK" && !status_line.starts_with("ERROR: ")) {
    return absl::InternalError("Missing DDL trace status");
  }
  return absl::OkStatus();
}
}  // namespace eqext
