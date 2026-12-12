export interface OwnerModelProvider {
  id: string;
  label: string;
  defaultModel: string;
  host: string;
  hasKey: boolean;
  status: string;
}

/** Resolve the model-provider section from the signed-in owner's saved provider records. */
export function modelProviderDirectory(providers: OwnerModelProvider[], query: string) {
  const needle = query.trim().toLowerCase();
  const matches = providers.filter((row) =>
    [row.label, row.host, row.defaultModel].join(" ").toLowerCase().includes(needle),
  );
  const hasOpenRouterProvider = providers.some((row) =>
    /openrouter/i.test([row.label, row.host].join(" ")),
  );
  return {
    providers: matches,
    showOpenRouterCard: !hasOpenRouterProvider &&
      (!needle || "openrouter model provider free models".includes(needle)),
  };
}
