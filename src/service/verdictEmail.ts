import type { StoredAward } from "../drizzle/grades";

export type VerdictEmailContact = {
  email: string;
  ccEmail: string | null;
  factoryNameTh: string;
};

export const verdictEmailCc = (contact: VerdictEmailContact): string | undefined =>
  contact.ccEmail && contact.ccEmail !== contact.email ? contact.ccEmail : undefined;

export const verdictFinishedJob = (contact: VerdictEmailContact, award: StoredAward | null) => ({
  email: contact.email,
  cc: verdictEmailCc(contact),
  grade: award?.grade ?? null,
  consecutiveYears: award?.consecutiveYears ?? null,
  factoryNameTh: contact.factoryNameTh,
});
