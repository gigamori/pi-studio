// Site configuration for the pi-studio documentation (VitePress).
//
// The Markdown under docs/ is the single source: the site adds no frontmatter to the pages and
// does not copy them. What the site publishes:
//   docs/manual/en, docs/manual/ja   the user manual   -> /en/, /ja/
//   docs/dev/{index,contributing,test-constraints}.md   the English developer pages -> /dev/
// A link from a published page to anything else in the repository (the other dev pages, README)
// is rewritten to its GitHub URL, so the pages stay readable on GitHub as well.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type DefaultTheme } from "vitepress";

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/gigamori/pi-studio";
const BRANCH = "main";

/**
 * Tokenizer of the site search. MiniSearch splits only at whitespace and punctuation, so an
 * unspaced Japanese clause would be one term and a word inside it could not be found. Every run
 * of CJK characters is cut into overlapping pairs instead; other text is split as before.
 *
 * VitePress writes this function into every page with toString() and revives it in the browser
 * with new Function(), so the body must not refer to anything outside itself.
 */
function bigramTokenize(text: string): string[] {
  const out: string[] = [];
  for (const chunk of text.split(/[\n\r\p{Z}\p{P}]+/u)) {
    if (!chunk) continue;
    for (const run of chunk.split(/([\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}ー々]+)/u)) {
      if (!run) continue;
      if (/^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}ー々]/u.test(run)) {
        const chars = [...run];
        if (chars.length === 1) out.push(run);
        else for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
      } else out.push(run);
    }
  }
  return out;
}

/** The dev pages published on the site; every other file in docs/dev stays on GitHub. */
const PUBLISHED_DEV_PAGES = ["index.md", "contributing.md", "test-constraints.md"];
const excludedDevPages = readdirSync(join(docsRoot, "dev"))
  .filter((name) => name.endsWith(".md") && !PUBLISHED_DEV_PAGES.includes(name))
  .map((name) => `dev/${name}`);

/** Sidebar order. The same list serves both languages; the link text is each page's own H1. */
const MANUAL_GROUPS: { en: string; ja: string; pages: string[] }[] = [
  {
    en: "Start here",
    ja: "はじめに",
    pages: [
      "quickstart",
      "getting-started",
      "authentication",
      "providers",
      "chat",
      "chat-screen",
      "glossary",
    ],
  },
  {
    en: "Sessions and context",
    ja: "セッションとコンテキスト",
    pages: ["sessions", "checkpoint", "todolist", "context-files", "skills", "subagent"],
  },
  {
    en: "Safety and access",
    ja: "安全とアクセス",
    pages: [
      "security",
      "setup",
      "security-shell-review",
      "browser-access",
      "security-browser-access",
      "web-host",
    ],
  },
  {
    en: "Projects and knowledge",
    ja: "プロジェクトと知識",
    pages: ["mcp", "llm-wiki", "taskflow", "kanban", "role-mode"],
  },
  {
    en: "Customize",
    ja: "カスタマイズ",
    pages: [
      "settings",
      "defaults-and-tools",
      "claude-agent-provider",
      "model-prompts",
      "codemode",
      "custom-tools",
      "packages",
      "env-preamble",
    ],
  },
  {
    en: "Help",
    ja: "困ったとき",
    pages: ["troubleshooting", "cli-differences", "usage-limit-resume"],
  },
];

const pageTitles = new Map<string, string>();

/** The title of a repository Markdown file: its H1. */
function pageTitle(repoPath: string): string {
  let title = pageTitles.get(repoPath);
  if (title === undefined) {
    title = h1Of(join(docsRoot, "..", repoPath));
    pageTitles.set(repoPath, title);
  }
  return title;
}

/** The site route of a repository file, or undefined when the file is not published. */
function siteRoute(repoPath: string): string | undefined {
  const manual = /^docs\/manual\/(en|ja)\/([^/]+)\.md$/.exec(repoPath);
  if (manual) return manual[2] === "index" ? `/${manual[1]}/` : `/${manual[1]}/${manual[2]}`;
  const dev = /^docs\/dev\/([^/]+)\.md$/.exec(repoPath);
  if (dev && PUBLISHED_DEV_PAGES.includes(`${dev[1]}.md`)) {
    return dev[1] === "index" ? "/dev/" : `/dev/${dev[1]}`;
  }
  return undefined;
}

/** GitHub's heading anchor: lower case, punctuation dropped (not - or _), spaces to hyphens. */
function githubSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

function h1Of(file: string): string {
  const text = readFileSync(file, "utf8");
  const match = /^#\s+(.+?)\s*$/m.exec(text);
  if (!match) throw new Error(`No H1 in ${file}`);
  return match[1];
}

function manualSidebar(lang: "en" | "ja"): DefaultTheme.SidebarItem[] {
  const dir = join(docsRoot, "manual", lang);
  const listed = new Set(["index", ...MANUAL_GROUPS.flatMap((group) => group.pages)]);
  // A page missing from the groups would be published but unreachable from the sidebar.
  const unlisted = readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3))
    .filter((name) => !listed.has(name));
  const missing = [...listed].filter((name) => !existsSync(join(dir, `${name}.md`)));
  if (unlisted.length > 0 || missing.length > 0) {
    throw new Error(
      `docs/.vitepress/config.mts MANUAL_GROUPS and docs/manual/${lang} differ: ` +
        `not in the sidebar [${unlisted.join(", ")}], no such page [${missing.join(", ")}]`,
    );
  }
  const items: DefaultTheme.SidebarItem[] = [
    { text: h1Of(join(dir, "index.md")), link: `/${lang}/` },
  ];
  for (const group of MANUAL_GROUPS) {
    items.push({
      text: group[lang],
      collapsed: false,
      items: group.pages.map((page) => ({
        text: h1Of(join(dir, `${page}.md`)),
        link: `/${lang}/${page}`,
      })),
    });
  }
  return items;
}

const devSidebar: DefaultTheme.SidebarItem[] = [
  { text: "Developer documentation", link: "/dev/" },
  { text: "Contributing", link: "/dev/contributing" },
  { text: "Test constraints", link: "/dev/test-constraints" },
];

const EDIT_LINK_PATTERN = `${REPO}/edit/${BRANCH}/docs/:path`;

/**
 * The icon files of the extension (assets/ at the repository root) as data: URIs, so that the site
 * keeps no copy of them. They are a few hundred bytes each. A data: URI is not touched by `base`.
 */
const assetPath = (name: string) => join(docsRoot, "..", "assets", name);
const svgDataUri = (name: string) =>
  `data:image/svg+xml,${encodeURIComponent(readFileSync(assetPath(name), "utf8").replace(/\r?\n\s*/g, ""))}`;
const pngDataUri = (name: string) =>
  `data:image/png;base64,${readFileSync(assetPath(name)).toString("base64")}`;

/**
 * The theme's own labels (outline title, menu, footer links, 404 page, ...) for the Japanese pages.
 * A locale's themeConfig replaces the top-level key as a whole, so editLink repeats its pattern.
 */
const jaThemeConfig: DefaultTheme.Config = {
  outline: { label: "このページの内容" },
  sidebarMenuLabel: "メニュー",
  darkModeSwitchLabel: "外観",
  lightModeSwitchTitle: "ライトテーマに切り替え",
  darkModeSwitchTitle: "ダークテーマに切り替え",
  returnToTopLabel: "トップに戻る",
  langMenuLabel: "言語を変更",
  skipToContentLabel: "コンテンツへスキップ",
  docFooter: { prev: "前のページ", next: "次のページ" },
  editLink: { pattern: EDIT_LINK_PATTERN, text: "GitHub でこのページを編集" },
  notFound: {
    title: "ページが見つかりません",
    quote: "お探しのページはありません。URL を確かめるか、ホームから探してください。",
    linkLabel: "ホームへ",
    linkText: "ホームに戻る",
  },
};

export default defineConfig({
  title: "Pi Studio",
  description: "Documentation for Pi Studio, an AI harness in the VS Code sidebar.",
  base: "/pi-studio/",
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: svgDataUri("icon.svg") }],
    ["link", { rel: "icon", type: "image/png", sizes: "256x256", href: pngDataUri("icon.png") }],
  ],
  cleanUrls: true,
  srcExclude: excludedDevPages,
  // The manual is written for GitHub; the page folders map to short site URLs.
  // The Japanese counterpart of the top page lives in docs/about and is served in the ja locale.
  rewrites: {
    "manual/en/:page*": "en/:page*",
    "manual/ja/:page*": "ja/:page*",
    "about/ja.md": "ja/about.md",
  },
  locales: {
    en: { label: "English", lang: "en", link: "/en/" },
    ja: { label: "日本語", lang: "ja", link: "/ja/", themeConfig: jaThemeConfig },
  },
  themeConfig: {
    // logo-light.svg is the dark glyph for the light theme; logo.svg is the light glyph for the dark one.
    logo: { light: svgDataUri("logo-light.svg"), dark: svgDataUri("logo.svg"), alt: "Pi Studio" },
    socialLinks: [{ icon: "github", link: REPO }],
    search: {
      provider: "local",
      options: {
        miniSearch: { options: { tokenize: bigramTokenize } },
        locales: {
          ja: {
            translations: {
              button: { buttonText: "検索", buttonAriaLabel: "検索" },
              modal: {
                displayDetails: "詳細を表示",
                resetButtonTitle: "検索条件をクリア",
                backButtonTitle: "検索を閉じる",
                noResultsText: "結果が見つかりません:",
                footer: {
                  selectText: "選択",
                  selectKeyAriaLabel: "Enter",
                  navigateText: "移動",
                  navigateUpKeyAriaLabel: "上矢印",
                  navigateDownKeyAriaLabel: "下矢印",
                  closeText: "閉じる",
                  closeKeyAriaLabel: "Esc",
                },
              },
            },
          },
        },
      },
    },
    editLink: {
      pattern: EDIT_LINK_PATTERN,
      text: "Edit this page on GitHub",
    },
    sidebar: {
      "/en/": manualSidebar("en"),
      "/ja/": manualSidebar("ja"),
      "/dev/": devSidebar,
    },
    nav: [
      { text: "Manual (en)", link: "/en/" },
      { text: "マニュアル (ja)", link: "/ja/" },
      { text: "Developers", link: "/dev/" },
    ],
  },
  markdown: {
    // The manual links to headings by their GitHub anchors ('agentsmd-and-claudemd'), which GitHub
    // builds by dropping punctuation; VitePress would turn each punctuation mark into a hyphen.
    anchor: { slugify: githubSlug },
    config(md) {
      // VitePress compiles each page as a Vue template, so a placeholder such as <name> in
      // running text (GitHub hides it, and Vue would fail on the missing end tag) is shown as
      // plain text instead. Paired tags (<kbd>…</kbd>) and void tags (<br>) are left alone.
      const VOID = new Set(["br", "hr", "img", "input", "wbr"]);
      md.core.ruler.push("unmatched-inline-html", (state) => {
        for (const block of state.tokens) {
          if (block.type !== "inline" || !block.children) continue;
          const open: { name: string; index: number }[] = [];
          const matched = new Set<number>();
          block.children.forEach((token, index) => {
            if (token.type !== "html_inline") return;
            const tag = /^<(\/?)([A-Za-z][\w-]*)[^>]*?(\/?)>$/.exec(token.content);
            if (!tag) return;
            const [, closing, name, selfClosing] = tag;
            const key = name.toLowerCase();
            if (selfClosing || VOID.has(key)) {
              matched.add(index);
            } else if (!closing) {
              open.push({ name: key, index });
            } else {
              const at = open.map((o) => o.name).lastIndexOf(key);
              if (at >= 0) {
                matched.add(open[at].index);
                matched.add(index);
                open.splice(at, 1);
              }
            }
          });
          block.children.forEach((token, index) => {
            if (
              token.type === "html_inline" &&
              /^<\/?[A-Za-z]/.test(token.content) &&
              !matched.has(index)
            ) {
              token.type = "text";
            }
          });
        }
        return true;
      });
      // Rewrites every relative link to a repository file. VitePress resolves a relative link
      // against the page's site URL, not its source path, so a link that leaves the page's
      // folder would break; each link is rewritten to its site route instead, or to its GitHub
      // URL when the target is not published. Runs after parsing and before VitePress's own
      // link handling, so a GitHub link is an ordinary external link.
      md.core.ruler.push("repo-links", (state) => {
        const realPath: string | undefined = state.env?.realPath;
        if (!realPath) return true;
        const source = posix.relative(
          docsRoot.replaceAll("\\", "/"),
          realPath.replaceAll("\\", "/"),
        );
        for (const block of state.tokens) {
          if (block.type !== "inline" || !block.children) continue;
          for (const [index, token] of block.children.entries()) {
            if (token.type !== "link_open") continue;
            const href = token.attrGet("href");
            if (!href || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) continue;
            const hashAt = href.indexOf("#");
            const pathPart = hashAt < 0 ? href : href.slice(0, hashAt);
            const hash = hashAt < 0 ? "" : href.slice(hashAt);
            const inRepo = posix.normalize(posix.join("docs", posix.dirname(source), pathPart));
            // A target that does not exist is left alone for the dead-link check.
            if (!existsSync(join(docsRoot, "..", inRepo))) continue;
            if (inRepo.startsWith("docs/manual/images/")) continue;
            const route = siteRoute(inRepo);
            // On a manual page, a link whose text is the file name of a published page
            // ([security.md](security.md#x)) shows that page's title instead. The Markdown stays as
            // written, which is how it reads on GitHub.
            const label = block.children[index + 1];
            if (
              route &&
              source.startsWith("manual/") &&
              label?.type === "text" &&
              block.children[index + 2]?.type === "link_close" &&
              (label.content === pathPart || label.content === posix.basename(pathPart))
            ) {
              label.content = pageTitle(inRepo);
            }
            token.attrSet(
              "href",
              route ? `${route}${hash}` : `${REPO}/blob/${BRANCH}/${inRepo}${hash}`,
            );
          }
        }
        return true;
      });
    },
  },
});
