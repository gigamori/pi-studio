export const WEB_SEARCH_URL = "https://pi.dev/packages/pi-web-search";

export const WEB_SEARCH_TITLE = "Web search extension (optional)";

export const WEB_SEARCH_CAUTIONS: readonly string[] = [
  "pi-studio does not manage this extension and has not checked its contents.",
  "An extension runs with the same permissions as pi-studio. The guards do not restrict the extension's own code.",
  "Search terms and the pages it reads are sent to outside services. Check where they go and what your organization's rules say.",
  "Instructions planted in a web page can reach the AI. Set the guards to Recommended or stricter.",
  'When you install it, pin a version (npm:<name>@<version>) and choose "Install without running scripts".',
];

/** The setup installs nothing here: it points to a third-party package page and lists the cautions. */
export function webSearchDetail(): string {
  const cautions = WEB_SEARCH_CAUTIONS.map((text, index) => `${index + 1}. ${text}`);
  return [
    `A third-party web search extension, pi-web-search, is listed on pi.dev: ${WEB_SEARCH_URL}`,
    "This is an introduction, not a recommendation. The setup installs nothing.",
    "",
    "Before you install it:",
    ...cautions,
  ].join("\n");
}

export interface WebSearchUi {
  /** True when the user chose to open the page. */
  show(title: string, detail: string): Promise<boolean>;
}

export interface WebSearchDeps {
  open(url: string): Promise<void>;
}

export async function runWebSearchIntro(ui: WebSearchUi, deps: WebSearchDeps): Promise<void> {
  if (await ui.show(WEB_SEARCH_TITLE, webSearchDetail())) await deps.open(WEB_SEARCH_URL);
}
