# Provider logos

The logos of the Tools' catalog (#623) are copied without visual modifications from the local Dust checkout,
commit `d875b06de1f2a7363c913e5f72f34aac367aaa34`, `sparkle/src/logo/src/platforms/<Name>.svg`. The MIT license
at the root of the Dust repository, `LICENSE`, covers it and is included as `DUST-LICENSE.txt` (Sparkle's own
`package.json` says ISC; the repository's root license is the one copied).

These marks identify the server's provider. Keep their original colors. The provider's name is always written next
to its logo, so the images are decorative for assistive technology.

`canva.svg` stays while Canva is out of the catalog, for its return (#892).

## Google Drive

`google-drive.png` is Google's own file, byte for byte: the "Google Drive product logo" linked from
[Use the Google Drive brand](https://developers.google.com/workspace/drive/api/guides/branding) (page last updated
2026-09-03), downloaded on 2026-11-05 from
`https://www.gstatic.com/images/branding/productlogos/drive_2026/v2/web-64dp/logo_drive_2026_color_2x_web_64dp.png`,
128 x 128 px, SHA-256 `39e2c15449e7fa75ebe3a29f3f99e2e9ee11b5ef36aebf4dda3d30e484635495`. Google links this PNG and
no SVG; drawing or tracing one would be an imitation, which the
[brand guidance](https://about.google/brand-resource-center/guidance/) forbids.

It is a Google trademark, not open source: `DUST-LICENSE.txt` does not cover it. That page says no pre-approval is
needed, under the Google Drive API Terms of Service, and that Google may ask for the use to change or stop. Its rules
for an app: use it to indicate that a file is stored in Google Drive or on a button that acts on it, resize it but make
no other change, and write the name in full, "Google Drive".

Google Drive is a trademark of Google Inc. Use of this trademark is subject to
[Google Permissions](https://about.google/brand-resource-center/).

When Google replaces the logo, download it again from that page and update this section.

## Model providers

The logos of Manage → Models (#1286) are [Simple Icons](https://simpleicons.org) files, byte for byte, downloaded on
2026-11-23 from unpkg: `anthropic.svg` and `deepseek.svg` from `simple-icons@16.38.1`, and `openai.svg` from
`simple-icons@13.21.0`, a release that still had it (later ones dropped it). Simple Icons releases its files under CC0; the marks
stay the trademarks of OpenAI, Anthropic and DeepSeek, used here only to name the provider of a model.

| File | SHA-256 |
| --- | --- |
| `openai.svg` | `2b4a04ddc2395b20d168694d3850ce2050a702c4a0cdeb4d8b31b9a970481a8c` |
| `anthropic.svg` | `1cc599f6ebce2016dc388cf84e54a52c6b13487655c7e243554d654c7bce1882` |
| `deepseek.svg` | `7a55a0a7391d116eba7d32807d6838478f9209f6034612941e74fbb14934e2ef` |

They are monochrome, with no fill of their own, so the page shows them on a light tile in both themes.
