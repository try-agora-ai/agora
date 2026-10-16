import { EventEmitter } from "node:events";

/** Stands in for the Node process: the test sends the signals and sees the exit code without ending the test runner. */
export function fakeProcess() {
  const signals = new EventEmitter();
  const exited = Promise.withResolvers<number>();
  const codes: number[] = [];
  return {
    on: (signal: NodeJS.Signals, listener: () => void) => signals.on(signal, listener),
    exit: (code: number) => {
      codes.push(code);
      exited.resolve(code);
    },
    send: (signal: NodeJS.Signals) => signals.emit(signal),
    exited: exited.promise,
    codes,
  };
}
