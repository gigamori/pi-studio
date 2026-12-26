// Theme of the pi-studio documentation site: VitePress's default theme, plus a screenshot of the
// chat on the top page. The image (docs/about/images/hero.png, the top of the phone screenshot) is
// imported here so that Vite hashes and serves it and no copy is kept under docs/public.
import { h } from "vue";
import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import heroShot from "../../about/images/hero.png";
import "./custom.css";

const ALT =
  "A Pi Studio chat: a request to summarize sales.csv, and the agent's table of sales by region with the month-over-month change";

const shot = (lazy: boolean) =>
  h("img", {
    class: "hero-shot",
    src: heroShot,
    alt: ALT,
    width: 420,
    height: 420,
    ...(lazy ? { loading: "lazy" } : {}),
  });

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      // 960px and wider: in the right half of the hero.
      "home-hero-image": () => shot(false),
      // Narrower: the hero's image slot is sized for a logo and sits above the text, so the same
      // screenshot goes under the feature cards instead (custom.css shows one of the two).
      "home-features-after": () => h("div", { class: "hero-shot-below" }, [shot(true)]),
    }),
} satisfies Theme;
