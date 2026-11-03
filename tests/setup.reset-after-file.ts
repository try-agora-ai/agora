import { afterAll } from "vitest";
import { resetAfterFile } from "./reset-after-file.ts";

// The setup file itself runs again for each test file, so the hook is registered for each of them.
afterAll(resetAfterFile);
