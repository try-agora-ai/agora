import { onTestFinished, vi } from "vitest";

/** jsdom does not fetch images; model the browser's image loader at the Radix boundary. */
export function portraitImages() {
  const images: HTMLImageElement[] = [];
  const BrowserImage = window.Image;
  const loader = vi.spyOn(window, "Image").mockImplementation(
    class extends BrowserImage {
      constructor() {
        super();
        Object.defineProperty(this, "complete", { value: true });
        Object.defineProperty(this, "naturalWidth", { value: 96 });
        images.push(this);
      }
    },
  );
  onTestFinished(() => loader.mockRestore());
  return images;
}
