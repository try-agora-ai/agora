// #819: Vitest runs a setup file again for each test file, even in a worker it keeps, and React holds on to the first
// hook it finds. Imported from here, render-count.ts keeps one copy per worker: the one React reports to.
import "./render-count.ts";
