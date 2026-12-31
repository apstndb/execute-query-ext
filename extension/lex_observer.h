#pragma once

#include <utility>

namespace eqext {
// A parser may run on any Web worker thread. Never redirect stdout, and
// restore the previous observer when a nested parse finishes.
struct Observer {
  using Sink = void (*)(void*, int, int, int);
  void* data;
  Sink sink;
  static inline thread_local const Observer* active = nullptr;

  Observer(void* data, Sink sink)
      : data(data), sink(sink), previous(std::exchange(active, this)) {}
  Observer(const Observer&) = delete;
  Observer& operator=(const Observer&) = delete;
  ~Observer() { active = previous; }

 private:
  const Observer* previous;
};
}  // namespace eqext
