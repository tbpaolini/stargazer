/** @file No-op Kin Companion stub for standalone web (GH Pages) and offline single-file builds */
export function createKinCompanion() {
  return {
    init: async () => {},
    open: () => {},
    close: () => {},
    isOpen: () => false,
    openForSubject: () => {},
    openReminderForSubject: () => {},
    syncVisibility: () => {}
  };
}
