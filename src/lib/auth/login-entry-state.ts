export type LoginEntryView = "checking" | "signed-in" | "form";

export function resolveLoginEntryView(input: {
  isPending: boolean;
  authenticated: boolean;
  sessionError?: string | null;
}): LoginEntryView {
  if (input.isPending) return "checking";
  if (input.authenticated) return "signed-in";
  // sessionError is a warning to show beside the form, not a reason to hide it.
  return "form";
}
