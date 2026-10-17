import { createCn } from "cn/config";

// #225: the steps the type scale adds to Tailwind's theme (index.css). Unknown to the merger, `text-13` would count as a
// text color, and a `text-muted-foreground` after it would drop the size.
export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [{ text: ["11", "13", "26", "38", "40", "44", "56"] }],
      leading: [{ leading: ["display", "wordmark", "tagline"] }],
    },
  },
});
