"use strict";

globalThis.GuardianSubmissionGate = (() => {
  const pending = new WeakSet();

  return Object.freeze({
    enter(field) {
      if (pending.has(field)) return false;
      pending.add(field);
      return true;
    },
    leave(field) {
      pending.delete(field);
    }
  });
})();
