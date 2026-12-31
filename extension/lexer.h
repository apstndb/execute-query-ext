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

// A non-null stream receives JSON Lines directly. Only text traces are retained
// in results. Layer errors are observations, not failures of the inspection.
absl::Status Inspect(absl::string_view sql, const googlesql::LanguageOptions& language,
                     Input input, absl::string_view stages, std::ostream* json_out, bool ranges,
                     std::vector<Stage>* results);
absl::Status InspectDDL(absl::string_view sql, const std::string& stage, std::string* text,
                        bool summary = false);
}  // namespace eqext
