// A small shell reader, enough to tell a command from text that only mentions one: the guard runs before every agent
// command and takes no dependency (#817). It never executes anything and never throws on odd input.

const WORD_END = new Set([" ", "\t", "\n", ";", "&", "|", "(", ")", "<", ">"]);
const ANSI_ESCAPES = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' };

class Reader {
  constructor(source) {
    this.source = source;
    this.at = 0;
    this.segments = [];
  }

  peek(offset = 0) {
    return this.source[this.at + offset];
  }

  startsWith(text) {
    return this.source.startsWith(text, this.at);
  }

  /** Reads commands until `closer`, appending each one (nested ones included) to `segments`. */
  list(closer) {
    let segment = newSegment();
    const pendingHeredocs = [];
    const flush = () => {
      if (segment.words.length || segment.redirects.length || segment.inputs.length) this.segments.push(segment);
      segment = newSegment();
    };
    while (this.at < this.source.length) {
      const char = this.peek();
      if (char === closer) {
        this.at += 1;
        break;
      }
      if (char === " " || char === "\t") {
        this.at += 1;
      } else if (char === "\n") {
        this.at += 1;
        for (const heredoc of pendingHeredocs.splice(0)) heredoc.segment.inputs.push(this.heredocBody(heredoc));
        flush();
      } else if (char === "#") {
        while (this.at < this.source.length && this.peek() !== "\n") this.at += 1;
      } else if (char === "\\" && this.peek(1) === "\n") {
        this.at += 2;
      } else if (char === "(") {
        this.at += 1;
        flush();
        this.list(")");
      } else if (char === ";" || char === "|" || char === ")") {
        this.at += 1;
        flush();
      } else if (char === "&" && this.peek(1) !== ">") {
        this.at += 1;
        flush();
      } else if (char === "<" || char === ">" || char === "&") {
        this.redirect(segment, pendingHeredocs);
      } else {
        const word = this.word();
        const isFileDescriptor = /^\d+$/.test(word.value) && (this.peek() === ">" || this.peek() === "<");
        if (!isFileDescriptor) segment.words.push(word);
      }
    }
    for (const heredoc of pendingHeredocs) heredoc.segment.inputs.push(this.heredocBody(heredoc));
    flush();
  }

  redirect(segment, pendingHeredocs) {
    if (this.startsWith("<(") || this.startsWith(">(")) {
      this.at += 2;
      this.list(")");
      return;
    }
    if (this.startsWith("<<<")) {
      this.at += 3;
      this.skipBlanks();
      segment.inputs.push(this.word().value);
      return;
    }
    if (this.startsWith("<<")) {
      this.at += 2;
      const stripTabs = this.peek() === "-";
      if (stripTabs) this.at += 1;
      this.skipBlanks();
      pendingHeredocs.push({ delimiter: this.word().value, stripTabs, segment });
      return;
    }
    const writes = this.peek() === ">" || this.peek() === "&";
    while (this.peek() === "<" || this.peek() === ">" || this.peek() === "&" || this.peek() === "|") this.at += 1;
    this.skipBlanks();
    const target = this.word().value;
    if (writes && target && !/^(\d+|-)$/.test(target)) segment.redirects.push(target);
  }

  heredocBody({ delimiter, stripTabs }) {
    const lines = [];
    while (this.at < this.source.length) {
      const end = this.source.indexOf("\n", this.at);
      const stop = end === -1 ? this.source.length : end;
      const line = this.source.slice(this.at, stop);
      this.at = end === -1 ? stop : stop + 1;
      if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
      lines.push(line);
    }
    return lines.join("\n");
  }

  word() {
    const word = { value: "", dynamic: false };
    while (this.at < this.source.length && !WORD_END.has(this.peek())) {
      const char = this.peek();
      if (char === "\\") {
        if (this.peek(1) !== "\n") word.value += this.peek(1) ?? "";
        this.at += 2;
      } else if (char === "'") {
        this.singleQuoted(word);
      } else if (char === '"') {
        this.doubleQuoted(word);
      } else if (char === "$" && this.peek(1) === "'") {
        this.ansiQuoted(word);
      } else if (char === "$" || char === "`") {
        this.expansion(word);
      } else {
        word.value += char;
        this.at += 1;
      }
    }
    return word;
  }

  singleQuoted(word) {
    const end = this.source.indexOf("'", this.at + 1);
    const stop = end === -1 ? this.source.length : end;
    word.value += this.source.slice(this.at + 1, stop);
    this.at = stop + 1;
  }

  doubleQuoted(word) {
    this.at += 1;
    while (this.at < this.source.length && this.peek() !== '"') {
      const char = this.peek();
      if (char === "\\") {
        const next = this.peek(1);
        if (next !== "\n") word.value += '"\\$`'.includes(next) ? next : `\\${next ?? ""}`;
        this.at += 2;
      } else if (char === "$" || char === "`") {
        this.expansion(word);
      } else {
        word.value += char;
        this.at += 1;
      }
    }
    this.at += 1;
  }

  ansiQuoted(word) {
    this.at += 2;
    while (this.at < this.source.length && this.peek() !== "'") {
      if (this.peek() !== "\\") {
        word.value += this.peek();
        this.at += 1;
        continue;
      }
      const next = this.peek(1);
      const hex = /^x([0-9a-fA-F]{1,2})/.exec(this.source.slice(this.at + 1, this.at + 4));
      if (hex) {
        word.value += String.fromCharCode(Number.parseInt(hex[1], 16));
        this.at += 1 + hex[0].length;
      } else {
        word.value += ANSI_ESCAPES[next] ?? next ?? "";
        this.at += 2;
      }
    }
    this.at += 1;
  }

  expansion(word) {
    word.dynamic = true;
    if (this.startsWith("$(")) {
      this.at += 2;
      word.value += "$(…)";
      this.list(")");
    } else if (this.peek() === "`") {
      word.value += "$(…)";
      const end = this.source.indexOf("`", this.at + 1);
      const stop = end === -1 ? this.source.length : end;
      this.segments.push(...parseShell(this.source.slice(this.at + 1, stop).replace(/\\`/g, "`")));
      this.at = stop + 1;
    } else if (this.startsWith("${")) {
      const end = this.source.indexOf("}", this.at);
      const stop = end === -1 ? this.source.length : end + 1;
      word.value += this.source.slice(this.at, stop);
      this.at = stop;
    } else {
      word.value += "$";
      this.at += 1;
      while (/\w/.test(this.peek() ?? "")) {
        word.value += this.peek();
        this.at += 1;
      }
    }
  }

  skipBlanks() {
    while (this.peek() === " " || this.peek() === "\t") this.at += 1;
  }
}

const newSegment = () => ({ words: [], redirects: [], inputs: [] });

/** Every simple command in `source`, including those inside `$(…)`, backticks and subshells. Heredocs stay as text. */
export function parseShell(source) {
  const reader = new Reader(source);
  reader.list(undefined);
  return reader.segments;
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "su"]);
const LEADING_KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "}", "time"]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const MAX_NESTING = 5;

export const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

const HC_VALUE_FLAGS = new Set(["--name", "--cwd", "--timeout"]);

/** The quoted command lines a wrapper runs. A prompt given to a program it launches is text, not a command. */
function quotedCommands(words) {
  const program = baseName(words[0]?.value ?? "");
  const spaced = (list) => list.flatMap((word) => (/\s/.test(word.value) ? [word.value] : []));
  if (program === "watch" || program === "ssh" || program === "parallel") return spaced(words.slice(1));
  if (program === "hc-project" && words[1]?.value === "test") {
    const separator = words.findIndex((word) => word.value === "--");
    return separator === -1 ? [] : spaced(words.slice(separator + 1));
  }
  if (program === "hc" && words[1]?.value === "run") {
    let at = 2;
    while (words[at]?.value.startsWith("-")) at += HC_VALUE_FLAGS.has(words[at].value) ? 2 : 1;
    return words[at] ? spaced([words[at]]) : [];
  }
  return [];
}

function nestedSources({ words, inputs }) {
  const sources = [];
  if (baseName(words[0]?.value ?? "") === "eval") {
    sources.push(
      words
        .slice(1)
        .map((word) => word.value)
        .join(" "),
    );
  }
  words.forEach((word, index) => {
    if (!SHELLS.has(baseName(word.value))) return;
    const flagged = words.slice(index + 1).findIndex((next) => /^-[a-z]*c[a-z]*$/.test(next.value));
    if (flagged !== -1 && words[index + 1 + flagged + 1]) {
      sources.push(words[index + 1 + flagged + 1].value);
    } else {
      sources.push(...inputs);
    }
  });
  sources.push(...quotedCommands(words));
  return sources;
}

/**
 * The commands `source` would run: leading keywords and assignments removed, and the text given to `bash -c`, `eval`,
 * `hc run` and the like read as commands too. Text given to anything else stays text, so a PR body can name a command.
 */
export function commandsIn(source, depth = 0) {
  return parseShell(source).flatMap((segment) => {
    const assignments = [];
    let start = 0;
    while (start < segment.words.length) {
      const { value } = segment.words[start];
      if (ASSIGNMENT.test(value)) assignments.push(value);
      else if (!LEADING_KEYWORDS.has(value)) break;
      start += 1;
    }
    const command = { ...segment, words: segment.words.slice(start), assignments };
    const nested = depth < MAX_NESTING ? nestedSources(command).flatMap((text) => commandsIn(text, depth + 1)) : [];
    return [command, ...nested];
  });
}
