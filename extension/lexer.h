#pragma once

#include <functional>
#include <iosfwd>
#include <string>
#include <vector>

#include "absl/status/status.h"
#include "absl/strings/string_view.h"
#include "googlesql/public/language_options.h"

namespace eqext {
absl::Status SetReservations(absl::string_view policy, googlesql::LanguageOptions* language);
std::string LanguageJson(googlesql::LanguageOptions language);
absl::Status ReadRequests(std::istream& in, std::ostream& out,
                          const std::function<absl::Status(absl::string_view)>& inspect);

enum class Input { Statement, Expression, Script };
struct Stage {
  std::string name;
  std::string text;
};

// Layer errors are observations. Only invalid inspection options fail the call.
absl::Status Inspect(absl::string_view sql, const googlesql::LanguageOptions& language,
                     Input input, absl::string_view stages, bool json, bool ranges,
                     std::vector<Stage>* results);
absl::Status InspectDDL(absl::string_view sql, const std::string& stage, std::string* text,
                        bool summary = false);
}  // namespace eqext
