/**
 * Portable shell scanner, transpiled from OpenCode v2.4.3
 * (anomalyco/opencode, tag v2.4.3, commit 4e517ca4987fd57daffef1b47dd16c31c165b114)
 * Source: packages/core/src/shell/scan.ts
 *
 * MIT License
 * Copyright (c) 2025 opencode
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 */
const BASH_REDIRECTS = ["&>>", "&>", "<<<", "<<-", "<<", "<>", "<&", ">&", ">|", ">>", ">", "<"];
const BASH_LIST_OPERATORS = ["&&", "||", "|&"];
const ZSH_LIST_OPERATORS = ["&&", "||", "|&", "&!", "&|"];
const BASH_CASE_OPERATORS = [";;&", ";;", ";&", ";|", ...BASH_LIST_OPERATORS];
const ZSH_CASE_OPERATORS = [";;&", ";;", ";&", ";|", ...ZSH_LIST_OPERATORS];
const BASH_BINDING_BUILTINS = /* @__PURE__ */ new Set([
  "declare",
  "typeset",
  "local",
  "export",
  "readonly",
  "private",
  "unset",
  "read",
  "getln",
  "vared",
  "getopts",
  "mapfile",
  "readarray",
  "compgen",
  "zparseopts",
  "zregexparse",
  "zformat",
  "zstyle",
  "zstat",
  "stat"
]);
const BASH_ARITHMETIC_COMPARISONS = /* @__PURE__ */ new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
const BASH_EXPANSION_RE = /\$(?:\\.|\\\n)*[({]|`/;
const BASH_ESCAPE_RE = /\\(?:x[\da-fA-F]{1,2}|[0-7]{1,3}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8})/;
const BASH_ASSIGNMENT_DECLARATIONS = /* @__PURE__ */ new Set(["declare", "typeset", "export", "readonly", "local"]);
const BASH_DECLARATIONS = /* @__PURE__ */ new Set([...BASH_ASSIGNMENT_DECLARATIONS, "unset", "unsetenv"]);
const BASH_PRECOMMANDS = /* @__PURE__ */ new Set(["builtin", "command", "time", "coproc", "!"]);
const ZSH_PRECOMMANDS = /* @__PURE__ */ new Set(["noglob", "nocorrect", "exec", "-"]);
const ZSH_ARITHMETIC_BUILTINS = /* @__PURE__ */ new Set([
  "integer",
  "float",
  "exit",
  "return",
  "shift",
  "break",
  "continue",
  "bye",
  "logout"
]);
const BASH_NON_FUNCTION_KEYWORDS = /* @__PURE__ */ new Set([
  "if",
  "for",
  "select",
  "case",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "in",
  "esac"
]);
const BASH_UNIT_STARTS = "\\$'\"`<>";
const MAX_INPUT_LENGTH = 64 * 1024;
const MAX_SUBSTITUTION_DEPTH = 32;
const TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]*(?=(?:\\\n)*(?:[ \t\n;|&()<>]|$))/y;
const BRACE_CLOSE_AHEAD_RE = /(?:\\\n)*(?:[ \t\n;&|()<>]|$)/y;
const SPACE_CONTINUATION_AHEAD_RE = /(?:\\\n)*[ \t\n]/y;
const NEGATION_AHEAD_RE = /(?:\\\n)*[ \t\n(]/y;
const COMPOUND_AHEAD = String.raw`(?=(?:!(?:[ \t]|\\\n)*)*(?:[{(]|\[\[(?:\\\n)*[ \t\n]|(?:if|while|until|for|select|case|repeat)\b))`;
const COPROC_AHEAD_RE = new RegExp(
  String.raw`coproc(?:[ \t]|\\\n)+(?:--(?:[ \t]|\\\n)+)?(?:[A-Za-z_][A-Za-z0-9_]*(?:[ \t]|\\\n)+)?` + COMPOUND_AHEAD,
  "y"
);
const TIME_AHEAD_RE = new RegExp(
  String.raw`time(?:[ \t]|\\\n)+(?:-p(?:[ \t]|\\\n)+)?(?:--(?:[ \t]|\\\n)+)?` + COMPOUND_AHEAD,
  "y"
);
const FUNCTION_HEAD_RE = /(function[ \t](?:[ \t]|\\\n)*)?([A-Za-z_][\w.:+@%-]*)?(?:[ \t]|\\\n)*(\([ \t]*\))?((?:[ \t\n]|\\\n|#[^\n]*\n)*)/y;
const FUNCTION_BODY_RE = /[{(]|\[\[(?=(?:\\\n)*[ \t\n])|(?:if|while|until|for|select|case|repeat)(?=(?:\\\n)*(?:[ \t\n(]|$))/y;
const DO_AHEAD_RE = /(?:[ \t\n;]|\\\n|#[^\n]*(?:\n|$))*(?:do(?=(?:\\\n)*(?:[ \t\n;{(]|$))|\{(?=(?:\\\n)*[ \t\n]))/y;
const NOFORK_OPEN_RE = /\$\{(?:\\\n)*(?:[ \t\n]|\|)/y;
const ZSH_SAFE_FLAGS_RE = /\$\{\((?:[@AaBbCcDEfFikLMmNnOopPqStUuVvWwXZz0-]|q[+]|[js]([^({[<\\])(?:(?!\1)[^)])*\1)*\)/y;
const ZSH_QUOTED_FLAG_ARG_RE = /[js]([^({[<\\])(?:(?!\1)[^)])*\1/g;
const ZSH_GLOB_MODIFIER_RE = /(?:[\^=~#+]|\\\n)*~/y;
const ZSH_GLOB_QUALIFIER_RE = /\((?:[/F.@=*rwxAIERWsStUG^MTNDn-]|[oO][nLlamcdN]|[amc][Mwhmsd]?[-+]?\d+|L[kKmMpPgGtT]?[-+]?\d+|[lY][-+]?\d+|\[[-+]?\d+(?:,[-+]?\d+)?\]|,)+\)(?=(?:\\\n)*(?:[ \t\n;&|<>)]|$))/y;
const ZSH_SUBSCRIPT_RE = /\$(?:[\^=+~#]|\\\n)*(?:[A-Za-z_](?:[A-Za-z0-9_]|\\\n)*|[@*#?$!0-9-])(?:\\\n)*\[/y;
const LINE_CONTINUATION_RE = /(?:\\\n)*/y;
const PARAMETER_PREFIX_RE = /(?:\\\n)*(?:\([^)]*\))?(?:[!#^=+~]|\\\n)*/y;
const PARAMETER_NAME_RE = /(?:[A-Za-z_](?:[A-Za-z0-9_]|\\\n)*|\d(?:\d|\\\n)*|[@*#?$!-])(?:\\\n)*/y;
const PARAMETER_PROMPT_RE = /@(?:\\\n)*[EP](?:\\\n)*\}/y;
const BASH_ANSI_ESCAPES = {
  a: "\x07",
  b: "\b",
  e: "\x1B",
  E: "\x1B",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "	",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?"
};
function scan(input, dialect = "posix") {
  if (input.length > MAX_INPUT_LENGTH) return { kind: "opaque", reason: "invalid-structure" };
  const context = { remaining: MAX_INPUT_LENGTH * MAX_SUBSTITUTION_DEPTH, dialect };
  const result = scanBash(input, 0, 0, context);
  if (result.kind === "opaque") return result;
  if (context.boundDollar && context.boundOpen && (context.evalSink || (context.boundBracket || context.sinkBracket) && context.variableSink))
    return { kind: "opaque", reason: "dynamic-execution" };
  return { kind: "scanned", commands: result.commands };
}
function bashStatement(state) {
  const structure = state.structures.at(-1);
  if (structure) structure.count++;
}
function bashInHeader(state) {
  const phase = state.structures.at(-1)?.phase;
  return phase === "header" || phase === "pattern" || phase === "do";
}
function atCommandStart(state) {
  return !state.words.length && !state.hasRedirect && !state.compoundEnd && !bashInHeader(state);
}
function pending(state) {
  return state.wordStarted || state.words.length > 0 || state.hasRedirect || state.compoundEnd;
}
function endBashList(state) {
  if (pending(state)) finishBashCommand(state, false, true);
  return !state.dangling;
}
function closeBashList(state, end) {
  if (!endBashList(state)) return { kind: "opaque", reason: "invalid-structure" };
  if (state.invalid) return { kind: "opaque", reason: state.invalid };
  if (state.structures.length) return { kind: "opaque", reason: "compound-command" };
  return { kind: "scanned", commands: state.commands, end };
}
function finishBashWord(state) {
  if (!state.wordStarted) return;
  if (/PS4/.test(state.word)) state.context.evalSink = true;
  const evaluation = bashWordEvaluation(state);
  if (state.context.dialect !== "bash" && (/(?:READ)?NULLCMD/.test(state.word) || (state.assignmentWord || evaluation === "binding") && /^(?:-[A-Za-z]*v)?(?:(?:dis_)?(?:functions|[gs]?aliases)|options|commands)(?:\+?=|\[|$)/.test(state.word)))
    state.invalid ??= "dynamic-execution";
  if (evaluation && bashEvaluatesExpansion(state, evaluation, state.context)) state.invalid ??= "dynamic-execution";
  if (state.word !== state.literal && state.commandWordIndex >= 0) {
    const builtin = state.words[bashBuiltinIndex(state)];
    if (builtin === "declare" || builtin === "typeset" || builtin === "local") state.context.evalSink = true;
  }
  if (state.outer) state.outer.output += ` ${state.literal} ${state.output}`;
  const structure = state.structures.at(-1);
  const repeatHeader = structure?.kind === "repeat" && structure.phase === "header";
  if (!state.redirectTarget && repeatHeader) structure.phase = "do";
  if (!state.redirectTarget && !repeatHeader) {
    if (!state.assignmentWord && state.commandWordIndex < 0) state.commandWordIndex = state.words.length;
    state.commandStart ??= state.wordStart;
    state.words.push(state.word);
    state.rawWords.push(state.input.slice(state.wordStart, state.wordEnd));
  }
  if (state.redirectTarget) {
    if (!state.dupRedirect || !/^(?:\d+-?|-)$/.test(state.input.slice(state.wordStart, state.wordEnd)))
      state.hasFileRedirect = true;
    state.redirectPrefixEnd ??= state.wordEnd;
  }
  state.redirectTarget = false;
  state.dupRedirect = false;
  state.hereString = false;
  state.word = "";
  state.literal = "";
  state.output = "";
  state.wordStarted = false;
  state.assignmentWord = false;
  state.assignmentHeadUnsafe = false;
}
function bashWordEvaluation(state) {
  if (state.redirectTarget) return state.hereString ? "deferred" : void 0;
  const structure = state.structures.at(-1);
  if (structure?.kind === "repeat" && structure.phase === "header") return "arithmetic";
  if (structure?.kind === "for" && structure.phase === "header" && structure.sawIn) return "deferred";
  if (state.commandWordIndex < 0) return state.assignmentWord ? "deferred" : void 0;
  const name = bashBuiltinIndex(state);
  const command = state.words[name];
  if (command === void 0) return void 0;
  if (command === "let" || state.context.dialect !== "bash" && ZSH_ARITHMETIC_BUILTINS.has(command))
    return "arithmetic";
  if (command === "set")
    return state.words.slice(name + 1).some((word) => /^[-+][A-Za-z0-9]*A/.test(word)) ? "binding" : "deferred";
  if (BASH_BINDING_BUILTINS.has(command)) {
    const options = state.words.slice(name + 1);
    if (options.some((word) => word.startsWith("-") && /[EFin]/.test(word))) return "arithmetic";
    if (state.assignmentWord && BASH_ASSIGNMENT_DECLARATIONS.has(command) && options.every((word) => !word.startsWith("-")) && (command === "export" || command === "readonly" || state.context.dialect === "zsh" || !/\+?=(?:\(|[$`])/.test(state.word)))
      return "deferred";
    return "binding";
  }
  if (command === "printf" || command === "print") {
    const options = [...state.words.slice(name + 1), state.word];
    const flag = command === "print" ? /^-[A-Za-z]*v/ : /^-v/;
    return options.some((word) => flag.test(word)) ? "binding" : void 0;
  }
  if (command === "wait")
    return /^-[nf]*p/.test(state.word) || /^-[nf]*p$/.test(state.words.at(-1) ?? "") ? "binding" : void 0;
  if (command === "test" || command === "[") {
    if (state.words.at(-1) === "-v") return "binding";
    if (state.context.dialect !== "bash" && state.words.at(-1) === "-t") return "arithmetic";
  }
  return void 0;
}
function bashBuiltinIndex(state) {
  let name = state.commandWordIndex;
  while (BASH_PRECOMMANDS.has(state.words[name] ?? "") || state.context.dialect !== "bash" && ZSH_PRECOMMANDS.has(state.words[name] ?? "")) {
    const precommand = state.words[name++];
    while (precommand !== "-" && state.words[name]?.startsWith("-")) {
      if (precommand === "exec" && /^-[cl]*a$/.test(state.words[name])) name++;
      name++;
    }
  }
  return name;
}
function finishBashCommand(state, boundary = false, newline = false) {
  finishBashWord(state);
  if (state.redirectTarget) state.invalid ??= "invalid-redirect";
  state.redirectTarget = false;
  if (state.compoundEnd && state.words.length > 0) state.invalid ??= "invalid-structure";
  const name = state.commandWordIndex;
  const inHeader = bashInHeader(state);
  if (name >= 0 && !state.words[name]) state.invalid ??= "invalid-structure";
  let owner;
  if (name >= 0 && !inHeader) {
    const resource = state.input.slice(state.commandStart, state.wordEnd).replace(/^[ \t\n]+|[ \t\n]+$/g, "");
    const command = {
      resource,
      words: state.words.slice(name),
      rawWords: state.rawWords.slice(name),
      ...name === 0 && !state.hasRedirect && BASH_DECLARATIONS.has(state.rawWords[0]) && resource.startsWith(state.rawWords[0]) ? { declaration: true } : {},
      ...state.redirectWordCount !== void 0 && state.redirectWordCount < state.words.length ? { redirectWordCount: state.redirectWordCount - name } : {}
    };
    state.commands.push(command);
    const builtin = bashBuiltinIndex(state);
    const builtinName = state.words[builtin];
    const builtinArgs = state.words.slice(builtin + 1);
    if (builtinName === "eval") state.context.evalSink = true;
    if (builtinName === "set" && builtinArgs.some((word) => /^-[A-Za-z0-9]*k/.test(word) || word === "keyword"))
      state.invalid ??= "dynamic-execution";
    if (builtinName === "alias" && builtinArgs.some((word) => word.includes("="))) state.invalid ??= "dynamic-execution";
    if (state.context.dialect !== "bash" && (builtinName === "emulate" || (builtinName === "setopt" || builtinName === "unsetopt" || builtinName === "set" && builtinArgs.some((word) => /^[-+][A-Za-z0-9]*o/.test(word))) && builtinArgs.some(
      (word) => /^-[A-Za-z0-9]*m/.test(word) || /^(?:no)?(?:globsubst|kshglob|promptsubst|promptvars|aliases)$/.test(
        word.replace(/^[-+][A-Za-z0-9]*?o/i, "").toLowerCase().replace(/[_-]/g, "")
      )
    )))
      state.invalid ??= "dynamic-execution";
    if (state.context.dialect !== "zsh" && builtinName === "compgen" && builtinArgs.some((word) => word.startsWith("-") && /[CF]/.test(word)))
      state.invalid ??= "dynamic-execution";
    if (BASH_BINDING_BUILTINS.has(builtinName ?? "")) {
      for (const heredoc of state.heredocs) heredoc.binding ??= true;
    }
    owner = command;
  } else if (name < 0 && !inHeader && state.commandStart !== void 0 && (state.hasFileRedirect || state.hasRedirect && !state.compoundEnd)) {
    const rawSpan = state.input.slice(state.commandStart, state.wordEnd);
    const leading = /^[ \t\n]+/.exec(rawSpan)?.[0].length ?? 0;
    const resource = rawSpan.slice(leading).replace(/[ \t\n]+$/g, "");
    if (resource) {
      const prefixEnd = state.redirectPrefixEnd !== void 0 ? Math.max(1, Math.min(resource.length, state.redirectPrefixEnd - state.commandStart - leading)) : resource.length;
      const prefixToken = resource.slice(0, prefixEnd);
      const command = {
        resource,
        words: [prefixToken],
        rawWords: [prefixToken],
        redirectPrefixEnd: prefixEnd
      };
      state.commands.push(command);
      owner = command;
    }
  }
  for (const heredoc of state.heredocs) {
    if (owner && newline && !heredoc.owned) {
      heredoc.command = owner;
      heredoc.start = state.commandStart;
    }
    heredoc.owned = true;
  }
  if (boundary && !state.words.length && !state.hasRedirect && !state.compoundEnd && !inHeader)
    state.invalid ??= "invalid-structure";
  if (state.words.length > (state.ampersandRedirectWords ?? Infinity)) state.invalid ??= "invalid-redirect";
  state.commands.push(...state.nestedCommands.splice(0));
  if (!inHeader && (state.words.length > 0 || state.hasRedirect)) bashStatement(state);
  state.words.length = 0;
  state.rawWords.length = 0;
  state.commandWordIndex = -1;
  state.commandStart = void 0;
  state.dupRedirect = false;
  state.hasRedirect = false;
  state.hasFileRedirect = false;
  state.redirectWordCount = void 0;
  state.redirectPrefixEnd = void 0;
  state.ampersandRedirectWords = void 0;
  state.compoundEnd = false;
  state.dangling = false;
}
function scanBash(input, start, depth, context, close, heredocs, outer) {
  if (depth > MAX_SUBSTITUTION_DEPTH || context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
  const state = {
    input,
    context,
    commands: [],
    nestedCommands: [],
    words: [],
    rawWords: [],
    heredocs: heredocs ?? [],
    structures: [],
    word: "",
    literal: "",
    output: "",
    wordStarted: false,
    wordStart: start,
    wordEnd: start,
    commandStart: void 0,
    redirectWordCount: void 0,
    redirectPrefixEnd: void 0,
    ampersandRedirectWords: void 0,
    commandWordIndex: -1,
    assignmentWord: false,
    assignmentHeadUnsafe: false,
    invalid: void 0,
    redirectTarget: false,
    dupRedirect: false,
    hereString: false,
    hasRedirect: false,
    hasFileRedirect: false,
    compoundEnd: false,
    dangling: false,
    outer
  };
  for (let index = start; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    const char = input[index];
    if (char === "\\" && input[index + 1] === "\n") {
      index++;
      continue;
    }
    if (!state.wordStarted) {
      state.wordStart = index;
      if (char === " " || char === "	") continue;
      if (char === "}" && state.words.length === 0 && !state.redirectTarget && (close === "}" || close === "nofork") && state.structures.length === 0 && (heredocs !== void 0 || state.heredocs.length === 0) && (close === "nofork" || testAt(BRACE_CLOSE_AHEAD_RE, input, index + 1)))
        return closeBashList(state, index);
      if (char === "}")
        return { kind: "opaque", reason: state.structures.length ? "compound-command" : "invalid-structure" };
      const step = scanBashCommandStart(state, index, depth, context);
      if (typeof step === "object") return step;
      if (step !== void 0) {
        index = step;
        continue;
      }
    }
    if (char === "\\" && index + 1 >= input.length) return { kind: "opaque", reason: "unterminated-escape" };
    if (!state.assignmentWord && (`'"\\`.includes(char) || char === "$" && (input[index + 1] === "'" || input[index + 1] === '"')))
      state.assignmentHeadUnsafe = true;
    const inCasePattern = state.structures.at(-1)?.phase === "pattern";
    const array = (char === "=" || char === "(") && state.assignmentWord && state.word.length > 1 && state.word.endsWith("=") && !state.word.endsWith("==") && (state.commandWordIndex < 0 || BASH_ASSIGNMENT_DECLARATIONS.has(state.rawWords[state.commandWordIndex]));
    if (char === "=" && (!state.wordStarted || array) && input[index + 1] === "(") {
      const end = scanBashNested(input, index + 2, depth, context, state.nestedCommands, ")");
      if (typeof end === "object") return end;
      state.wordStarted = true;
      state.word += input.slice(index, end + 1);
      index = end;
      state.wordEnd = index + 1;
      continue;
    }
    const unit = BASH_UNIT_STARTS.includes(char) ? scanBashUnit(
      input,
      index,
      depth,
      context,
      state.nestedCommands,
      "word",
      !state.assignmentWord && state.commandWordIndex >= 0 && !BASH_DECLARATIONS.has(state.rawWords[0]),
      state
    ) : void 0;
    if (typeof unit === "object") return unit;
    if (unit !== void 0) {
      state.wordStarted = true;
      index = unit;
      state.wordEnd = index + 1;
      continue;
    }
    if (char === "[" && !inCasePattern && !state.assignmentWord && !state.assignmentHeadUnsafe && state.commandWordIndex < 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(state.word)) {
      const subscript = [];
      const end = scanBashSubscript(input, index + 1, depth, context, subscript, BASH_SPANS.assignmentSubscript);
      if (typeof end === "object") return end;
      const assign = bashOperator(input, end + 1, ["+=", "="]);
      if (typeof assign === "object") return assign;
      if (assign) {
        if (context.dialect === "posix" && /[$`]/.test(input.slice(index + 1, end)))
          return { kind: "opaque", reason: "invalid-structure" };
        state.nestedCommands.push(...subscript);
        state.assignmentWord = true;
        state.word += input.slice(index, end + 1);
        index = end;
        state.wordEnd = index + 1;
        continue;
      }
    }
    if (char === "(" && (array || (inCasePattern || context.dialect === "bash") && /[?*+@!]$/.test(state.word))) {
      const mode = array ? "array" : "pattern";
      const end = scanBashArrayOrPattern(input, index, depth + 1, context, state.nestedCommands, mode);
      if (typeof end === "object") return end;
      if (bashCrossesHeredoc(state, index, end)) return { kind: "opaque", reason: "heredoc" };
      if (array && end + 1 < input.length && !" 	\n;&|<>)".includes(input[end + 1]))
        return { kind: "opaque", reason: "invalid-structure" };
      state.wordStarted = true;
      state.word += input.slice(index, end + 1);
      index = end;
      state.wordEnd = index + 1;
      continue;
    }
    if (char === "#" && !state.wordStarted) {
      const newline = input.indexOf("\n", index);
      if (newline === -1) break;
      index = newline - 1;
      continue;
    }
    if ("<>&|;\n".includes(char)) {
      const step = scanBashOperatorOrSeparator(state, index, depth, context);
      if (typeof step === "object") return step;
      index = step;
      continue;
    }
    if (inCasePattern && char === ")") {
      finishBashWord(state);
      index--;
      continue;
    }
    if (char === ")") {
      if (close !== ")" || state.structures.length > 0 || heredocs === void 0 && state.heredocs.length > 0)
        return { kind: "opaque", reason: "compound-command" };
      return closeBashList(state, index);
    }
    if (char === "(" && context.dialect === "zsh" && state.wordStarted && !inCasePattern && testAt(ZSH_GLOB_QUALIFIER_RE, input, index)) {
      const end = ZSH_GLOB_QUALIFIER_RE.lastIndex - 1;
      bashAppend(state, input.slice(index, end + 1));
      index = end;
      state.wordEnd = index + 1;
      continue;
    }
    if (char === "(") return { kind: "opaque", reason: state.wordStarted ? "dynamic-execution" : "compound-command" };
    if (/\s/.test(char) && !" 	\n".includes(char)) return { kind: "opaque", reason: "invalid-structure" };
    if (char === " " || char === "	") {
      finishBashWord(state);
      continue;
    }
    state.wordStarted = true;
    if (char === "=" && !state.assignmentWord && !state.assignmentHeadUnsafe && /^[A-Za-z_][A-Za-z0-9_]*\+?$/.test(state.word))
      state.assignmentWord = true;
    bashAppend(state, char);
    state.wordEnd = index + 1;
  }
  if (close) return { kind: "opaque", reason: close === ")" ? "command-substitution" : "invalid-structure" };
  if (state.heredocs.length) return { kind: "opaque", reason: "heredoc" };
  return closeBashList(state, input.length);
}
function scanBashOperatorOrSeparator(state, index, depth, context) {
  const input = state.input;
  const char = input[index];
  const redirect = "<>&".includes(char) ? bashOperator(input, index, BASH_REDIRECTS) : void 0;
  if (typeof redirect === "object") return redirect;
  const caseHead = state.structures.at(-1);
  if (redirect && caseHead?.kind === "case" && caseHead.phase !== "body")
    return { kind: "opaque", reason: "invalid-redirect" };
  if (redirect) {
    state.hasRedirect = true;
    state.commandStart ??= state.wordStart;
    if (state.redirectTarget) state.invalid ??= "invalid-redirect";
    const fdPrefix = state.wordStarted && !state.assignmentHeadUnsafe && /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(state.word);
    if (fdPrefix) {
      state.word = "";
      state.literal = "";
      state.output = "";
      state.wordStarted = false;
    }
    if (!fdPrefix) finishBashWord(state);
    if (redirect.startsWith("&") && context.dialect === "posix") state.ampersandRedirectWords ??= state.words.length;
    if (state.redirectWordCount === void 0 && state.commandWordIndex >= 0) {
      state.redirectWordCount = state.words.length;
    }
    if (redirect === "<<" || redirect === "<<-") {
      const delimiter = bashHeredocDelimiter(input, index + redirect.length, redirect === "<<-", context.dialect);
      if (!delimiter) return { kind: "opaque", reason: "invalid-redirect" };
      state.hasFileRedirect = true;
      state.redirectPrefixEnd ??= " 	".includes(input[index + redirect.length] ?? "") ? index + redirect.length : delimiter.end + 1;
      state.heredocs.push(delimiter);
      state.wordEnd = delimiter.end + 1;
      state.redirectTarget = false;
      state.dupRedirect = false;
      return delimiter.end;
    }
    if (" 	\n".includes(input[index + redirect.length] ?? "")) state.redirectPrefixEnd ??= index + redirect.length;
    state.redirectTarget = true;
    state.dupRedirect = redirect === "<&" || redirect === ">&";
    state.hereString = redirect === "<<<";
    return index + redirect.length - 1;
  }
  if (state.structures.at(-1)?.phase === "pattern" && char === "|") {
    finishBashWord(state);
    return index - 1;
  }
  const structure = state.structures.at(-1);
  const caseBody = structure?.kind === "case" && structure.phase === "body";
  const operators = context.dialect === "zsh" ? caseBody ? ZSH_CASE_OPERATORS : ZSH_LIST_OPERATORS : caseBody ? BASH_CASE_OPERATORS : BASH_LIST_OPERATORS;
  const operator = bashOperator(input, index, operators);
  if (typeof operator === "object") return operator;
  const separator = operator ?? char;
  if (caseBody && separator.startsWith(";") && separator.length > 1) {
    if (!endBashList(state)) return { kind: "opaque", reason: "invalid-structure" };
    structure.phase = "pattern";
    structure.patternStarted = false;
    return index + separator.length - 1;
  }
  if (structure?.kind === "case" && (structure.phase === "header" || structure.phase === "pattern")) {
    if (separator !== "\n") return { kind: "opaque", reason: "compound-command" };
    if (structure.phase === "pattern" && (state.wordStarted || state.words.length > 0))
      return { kind: "opaque", reason: "compound-command" };
    finishBashWord(state);
    return readBashHeredocs(state, index, depth, context);
  }
  if ((structure?.kind === "for" || structure?.kind === "repeat") && (structure.phase === "header" || structure.phase === "do")) {
    if (separator !== ";" && separator !== "\n") return { kind: "opaque", reason: "compound-command" };
    if (structure.phase === "header" && !structure.sawIn && !state.wordStarted && state.words.length === 0)
      return { kind: "opaque", reason: "compound-command" };
  }
  if (separator === "\n" && !pending(state)) return readBashHeredocs(state, index, depth, context);
  if (separator === ";" && context.dialect === "zsh" && !pending(state) && !state.dangling) return index;
  finishBashCommand(state, true, separator === "\n");
  if (structure?.kind === "for" && structure.phase === "header") structure.phase = "do";
  state.dangling = !(separator === ";" || separator === "\n" || separator.startsWith("&") && separator !== "&&");
  if (separator === "\n" && state.heredocs.length) return index - 1;
  return index + separator.length - 1;
}
function bashCommandKey(command) {
  return JSON.stringify([command.resource, command.words]);
}
function readBashHeredocs(state, index, depth, context) {
  let end = index;
  for (const heredoc of state.heredocs.splice(0)) {
    const body = bashHeredoc(state.input, end + 1, heredoc);
    if (!body) return { kind: "opaque", reason: "heredoc" };
    if (heredoc.command) heredoc.command.resource = state.input.slice(heredoc.start, body.end).trim();
    const text = heredoc.quoted ? { word: body.source, literal: body.source, output: "" } : bashText();
    if (!heredoc.quoted) {
      const expansion = scanBashSpan(body.source, 0, depth, context, state.commands, BASH_SPANS.heredoc, true, text);
      if (typeof expansion === "object") return expansion;
    }
    if (heredoc.binding) bashEvaluatesExpansion(text, "deferred", context);
    end = body.end;
  }
  return end;
}
function bashCrossesHeredoc(state, start, end) {
  return state.heredocs.length > 0 && state.input.slice(start, end).includes("\n");
}
function scanBashCommandStart(state, index, depth, context) {
  const input = state.input;
  const char = input[index];
  const structure = state.structures.at(-1);
  if (structure?.phase === "pattern" && !structure.patternStarted && !state.words.length && char === "(") {
    structure.patternStarted = true;
    return index;
  }
  if (structure?.phase === "pattern" && char === "|") {
    if (!state.words.length) return { kind: "opaque", reason: "compound-command" };
    finishBashWord(state);
    structure.patternStarted = true;
    return index;
  }
  if (structure?.phase === "pattern" && char === ")") {
    if (!state.words.length) return { kind: "opaque", reason: "compound-command" };
    finishBashCommand(state);
    structure.phase = "body";
    structure.count = 0;
    return index;
  }
  if (structure?.kind === "for" && structure.phase === "header" && char === "(" && input[index + 1] !== "(") {
    const end = scanBashArrayOrPattern(input, index, depth + 1, context, state.nestedCommands, "array");
    if (typeof end === "object") return end;
    if (bashCrossesHeredoc(state, index, end)) return { kind: "opaque", reason: "heredoc" };
    finishBashCommand(state);
    structure.phase = "do";
    structure.parenthesized = true;
    if (!testAt(DO_AHEAD_RE, input, end + 1)) state.structures.pop();
    return end;
  }
  if (structure?.kind === "repeat" && structure.phase === "do" && char !== "\n" && char !== "#" && char !== ";") {
    if (matchAt(TOKEN_RE, input, index)?.[0] !== "do") state.structures.pop();
  }
  const keywordStep = scanBashKeyword(state, index, depth, context);
  if (keywordStep !== void 0) return keywordStep;
  if (structure?.kind === "for" && structure.phase === "do" && char !== "\n" && char !== "#" && char !== ";") {
    if (char !== "{" || !testAt(SPACE_CONTINUATION_AHEAD_RE, input, index + 1)) return { kind: "opaque", reason: "compound-command" };
    state.structures.pop();
  }
  const atStart = atCommandStart(state);
  const functionHead = atStart && char === "(" ? bashFunctionHeadLength(input, index) : 0;
  if (functionHead) return index + functionHead - 1;
  if (atStart && char === "!") {
    if (testAt(NEGATION_AHEAD_RE, input, index + 1)) return index;
  }
  const forHeader = structure?.kind === "for" && structure.phase === "header";
  const compoundOpen = (atStart || forHeader) && "([".includes(char) ? bashOperator(input, index, ["((", "[["]) : void 0;
  if (typeof compoundOpen === "object") return compoundOpen;
  if (compoundOpen === "((") {
    if (forHeader && state.words.length > 0) return { kind: "opaque", reason: "compound-command" };
    const span = forHeader ? BASH_SPANS.forArithmetic : BASH_SPANS.arithmetic;
    const end = scanBashArithmetic(input, index + 2, depth, context, state.commands, span);
    if (typeof end === "number") {
      if (bashCrossesHeredoc(state, index, end)) return { kind: "opaque", reason: "heredoc" };
      if (!forHeader && context.dialect === "posix") {
        const subshells = scanBash(input, index + 1, depth + 1, context, ")");
        if (subshells.kind === "opaque") return subshells;
        if (subshells.end !== end) return { kind: "opaque", reason: "compound-command" };
        const seen = new Set(state.commands.map(bashCommandKey));
        state.commands.push(...subshells.commands.filter((command) => !seen.has(bashCommandKey(command))));
      }
      if (forHeader) {
        structure.phase = "do";
        structure.sawIn = true;
      }
      if (!forHeader) {
        bashStatement(state);
        state.compoundEnd = true;
      }
      return end;
    }
    if (end) return end;
    if (forHeader) return { kind: "opaque", reason: "invalid-structure" };
  }
  if (atStart && (char === "(" || char === "{" && testAt(SPACE_CONTINUATION_AHEAD_RE, input, index + 1))) {
    const group = scanBash(input, index + 1, depth + 1, context, char === "{" ? "}" : ")", state.heredocs);
    if (group.kind === "opaque") return group;
    if (!input.slice(index + 1, group.end).trim()) return { kind: "opaque", reason: "invalid-structure" };
    state.commands.push(...group.commands);
    bashStatement(state);
    state.compoundEnd = true;
    return group.end;
  }
  if (atStart && compoundOpen === "[[" && testAt(SPACE_CONTINUATION_AHEAD_RE, input, index + 2)) {
    const end = scanBashConditional(input, index + 2, depth, context, state.commands);
    if (typeof end === "object") return end;
    if (bashCrossesHeredoc(state, index, end)) return { kind: "opaque", reason: "heredoc" };
    bashStatement(state);
    state.compoundEnd = true;
    return end;
  }
  return void 0;
}
function scanBashKeyword(state, index, depth, context) {
  const input = state.input;
  const char = input[index];
  if (!(char >= "A" && char <= "Z" || char >= "a" && char <= "z" || char === "_")) return void 0;
  const structure = state.structures.at(-1);
  const token = matchAt(TOKEN_RE, input, index)?.[0];
  const end = index + (token?.length ?? 0) - 1;
  if (structure?.kind === "case" && structure.phase === "header" && token === "in") {
    if (state.words.length !== 1 || state.hasRedirect) return { kind: "opaque", reason: "compound-command" };
    finishBashCommand(state);
    structure.phase = "pattern";
    structure.patternStarted = false;
    return end;
  }
  if (structure?.kind === "for" && (structure.phase === "header" || structure.phase === "do") && !structure.sawIn && !structure.parenthesized && token === "in" && (structure.phase === "do" || state.words.length >= 1)) {
    structure.sawIn = true;
    structure.phase = "header";
    return end;
  }
  if (structure?.phase === "pattern" && !structure.patternStarted && !state.words.length && token === "esac") {
    state.structures.pop();
    bashStatement(state);
    state.compoundEnd = true;
    return end;
  }
  if (structure?.kind === "for" && structure.phase === "header" && !structure.sawIn && state.words.length === 1 && !state.hasRedirect && token === "do") {
    finishBashCommand(state);
    structure.phase = "do";
  }
  const inHeader = bashInHeader(state);
  if (token && ["then", "elif", "else", "fi", "do", "done", "esac"].includes(token) && !state.words.length && !state.redirectTarget && (!inHeader || token === "do" && structure?.phase === "do")) {
    if (state.hasRedirect && context.dialect !== "zsh" || !endBashList(state) || !structure)
      return { kind: "opaque", reason: "compound-command" };
    if (token === "then") {
      if (structure.kind !== "if" || structure.phase !== "condition" || !structure.count)
        return { kind: "opaque", reason: "compound-command" };
      structure.phase = "body";
      structure.count = 0;
      return end;
    }
    if (token === "elif" || token === "else") {
      if (structure.kind !== "if" || structure.phase !== "body" || !structure.count || structure.sawElse)
        return { kind: "opaque", reason: "compound-command" };
      structure.phase = token === "elif" ? "condition" : "body";
      structure.sawElse = token === "else";
      structure.count = 0;
      return end;
    }
    if (token === "do") {
      if (!["for", "while", "until", "repeat"].includes(structure.kind) || !["condition", "do"].includes(structure.phase) || structure.kind !== "for" && structure.kind !== "repeat" && !structure.count)
        return { kind: "opaque", reason: "compound-command" };
      structure.phase = "body";
      structure.count = 0;
      return end;
    }
    if (token === "fi" && (structure.kind !== "if" || structure.phase !== "body" || !structure.count) || token === "done" && (!["for", "while", "until", "repeat"].includes(structure.kind) || structure.phase !== "body" || !structure.count) || token === "esac" && (structure.kind !== "case" || structure.phase === "header"))
      return { kind: "opaque", reason: "compound-command" };
    state.structures.pop();
    bashStatement(state);
    state.compoundEnd = true;
    return end;
  }
  if (!atCommandStart(state)) return void 0;
  const definitionLength = bashFunctionHeadLength(input, index);
  if (definitionLength > 0) return index + definitionLength - 1;
  if (token === "if" || token === "while" || token === "until" || token === "for" || token === "select" || token === "case" || token === "repeat" && context.dialect !== "bash") {
    if (depth + state.structures.length >= MAX_SUBSTITUTION_DEPTH) return { kind: "opaque", reason: "compound-command" };
    state.structures.push({
      kind: token === "select" ? "for" : token,
      phase: ["for", "select", "case", "repeat"].includes(token) ? "header" : "condition",
      count: 0
    });
    state.dangling = false;
    return end;
  }
  const prefix = token === "coproc" ? COPROC_AHEAD_RE : token === "time" ? TIME_AHEAD_RE : void 0;
  const prefixMatch = prefix && matchAt(prefix, input, index)?.[0];
  if (prefixMatch) return index + prefixMatch.length - 1;
  return void 0;
}
function bashFunctionHeadLength(input, start) {
  const head = matchAt(FUNCTION_HEAD_RE, input, start);
  if (!head || (head[1] ? !head[2] : !head[3] || BASH_NON_FUNCTION_KEYWORDS.has(head[2] ?? ""))) return 0;
  return testAt(FUNCTION_BODY_RE, input, start + head[0].length) ? head[0].length - head[4].length : 0;
}
const BASH_SPANS = {
  double: { close: '"', reject: "", mode: "quoted" },
  heredoc: { reject: "", mode: "quoted" },
  // Bash rereads `((...))` it cannot parse as arithmetic, such as text with a comment, as nested subshells.
  arithmetic: { open: "(", close: ")", reject: ";#}", mode: "arithmetic" },
  forArithmetic: { open: "(", close: ")", reject: "#}", mode: "arithmetic" },
  bracketArithmetic: { close: "]", reject: `;|&<>()[
'"\\#`, mode: "arithmetic" },
  subscript: { open: "[", close: "]", reject: '"}', mode: "arithmetic" },
  quotedSubscript: { open: "[", close: "]", reject: '"', mode: "quoted" },
  // Dash splits an assignment subscript at blanks and operators, so Bash and Zsh assignments diverge.
  assignmentSubscript: { open: "[", close: "]", reject: " 	\n\r\v\f;&|<>()", mode: "arithmetic" },
  // Single quotes are literal here in some shells and quoting in others, so reject what either reading
  // would parse structurally and scan the contents for expansions. Inside a double-quoted parameter, Zsh and
  // Dash read them literally even within subscripts and arithmetic, where `"` and `}` would end the parameter.
  arithmeticQuote: { close: "'", reject: '()[];"}', mode: "quoted" },
  arithmeticDouble: { close: '"', reject: "()[];}", mode: "quoted" },
  parameterQuote: { close: "'", reject: '"}[]', mode: "quoted" }
};
function scanBashUnit(input, index, depth, context, commands, mode, allowBracket, text) {
  const char = input[index];
  const next = input[index + 1] ?? "\0";
  if (char === "\\") {
    if (mode === "quoted" && !'$`"\\\n'.includes(next)) return void 0;
    if (text && next !== "\n") bashAppend(text, input.slice(index + 1, index + 2));
    return index + 1;
  }
  if (char === "$" && context.dialect !== "bash" && zshEvaluates(input, index))
    return { kind: "opaque", reason: "dynamic-execution" };
  if (char === "$" && context.dialect !== "bash" && (mode === "word" || mode === "quoted") && testAt(ZSH_SUBSCRIPT_RE, input, index)) {
    const bracket = ZSH_SUBSCRIPT_RE.lastIndex;
    const subscript = bashText();
    const span = mode === "quoted" ? BASH_SPANS.quotedSubscript : BASH_SPANS.subscript;
    const end2 = scanBashSubscript(input, bracket, depth, context, commands, span, subscript);
    if (typeof end2 === "object") return end2;
    if (text) text.word += `${input.slice(index, bracket)}${subscript.word}]`;
    return end2;
  }
  const opener = char === "$" ? bashOperator(input, index, ["$$", "$((", "$(", "${", "$[", "$'", '$"']) : mode === "word" && (char === "<" || char === ">") ? bashOperator(input, index, [`${char}(`]) : void 0;
  if (typeof opener === "object") return opener;
  if (opener === "$$") {
    const quoteStart = matchAt(LINE_CONTINUATION_RE, input, index + 2) ? LINE_CONTINUATION_RE.lastIndex : index + 2;
    if (input[quoteStart] === "'") {
      const nextQuote = input.indexOf("'", quoteStart + 1);
      if (nextQuote < 0) return { kind: "opaque", reason: "unterminated-quote" };
      if (input.slice(quoteStart + 1, nextQuote).includes("\\") && input.includes("'", nextQuote + 1))
        return { kind: "opaque", reason: "unterminated-quote" };
    }
    if (text) text.word += "$$";
    return index + 1;
  }
  if (mode === "word" && opener === "$'") {
    const quote = bashAnsiQuote(input, index + 1, context.dialect);
    if ("reason" in quote) return quote;
    const firstQuote = input.indexOf("'", index + 2);
    if (quote.end !== firstQuote && (context.dialect !== "bash" && index >= 2 && input[index - 2] === "$" || context.dialect === "posix" && (input.indexOf("'", firstQuote + 1) < quote.end || /[#"\n]|\\'/.test(input.slice(firstQuote + 1)))))
      return { kind: "opaque", reason: "unterminated-quote" };
    if (text) bashAppend(text, quote.value);
    return quote.end;
  }
  if (mode === "arithmetic" && opener === "$'") {
    const quote = bashAnsiQuote(input, index + 1, context.dialect);
    if ("reason" in quote || quote.end !== input.indexOf("'", index + 2) || /[()[\];"}]/.test(quote.value))
      return { kind: "opaque", reason: "invalid-structure" };
    if (text) bashAppend(text, quote.value);
    return scanBashSpan(input, index + 2, depth, context, commands, BASH_SPANS.arithmeticQuote, allowBracket, text);
  }
  if (mode === "word" && char === "'") {
    const end2 = input.indexOf("'", index + 1);
    if (end2 < 0) return { kind: "opaque", reason: "unterminated-quote" };
    if (text) bashAppend(text, input.slice(index + 1, end2));
    return end2;
  }
  if (mode === "arithmetic" && char === "'")
    return scanBashSpan(input, index + 1, depth, context, commands, BASH_SPANS.arithmeticQuote, allowBracket, text);
  if (mode === "word" && opener === '$"')
    return scanBashSpan(input, index + 2, depth, context, commands, BASH_SPANS.double, allowBracket, text);
  if (mode !== "quoted" && char === '"') {
    const span = mode === "arithmetic" ? BASH_SPANS.arithmeticDouble : BASH_SPANS.double;
    return scanBashSpan(input, index + 1, depth, context, commands, span, allowBracket, text);
  }
  const end = opener === "<(" || opener === ">(" ? scanBashNested(input, index + 2, depth, context, commands, ")") : opener && opener !== "$'" && opener !== '$"' || char === "`" ? scanBashDollarOrBacktick(input, index, depth, context, commands, mode !== "word", allowBracket, text) : void 0;
  if (end === void 0 && char === "$" && /[A-Za-z_0-9@*#?$!-]/.test(next)) {
    if (text) text.word += "$";
    return index;
  }
  if (text && typeof end === "number") text.word += input.slice(index, end + 1);
  return end;
}
function zshEvaluates(input, index) {
  let at = index + 1;
  if (input.startsWith("{\\\n", at)) return true;
  if (input[at] === "{" && input[at + 1] === "(") {
    if (!testAt(ZSH_SAFE_FLAGS_RE, input, index)) return true;
    at = ZSH_SAFE_FLAGS_RE.lastIndex;
  }
  if (input[at] === "{") at++;
  return testAt(ZSH_GLOB_MODIFIER_RE, input, at);
}
function bashAppend(text, value) {
  text.word += value;
  text.literal += value;
}
function bashEvaluatesExpansion(text, evaluation, context) {
  const combined = `${text.literal} ${text.output}`;
  const hasExpansion = BASH_EXPANSION_RE.test(combined);
  const hasEscape = BASH_ESCAPE_RE.test(combined);
  if (hasExpansion || hasEscape || /[$`]/.test(text.literal)) context.boundDollar = true;
  if (hasExpansion || hasEscape || /[({`]/.test(text.literal)) context.boundOpen = true;
  if (hasExpansion || hasEscape || text.output.trim() || combined.includes("[")) context.boundBracket = true;
  if (evaluation === "deferred") return false;
  if (text.word.includes("[") || combined.includes("[")) context.sinkBracket = true;
  if (evaluation === "arithmetic" ? /[A-Za-z_]|(?:\$(?![?#!-]|\$(?!\[)))/.test(text.word) : text.word.includes("$") || combined.includes("["))
    context.variableSink = true;
  if (evaluation === "arithmetic") return hasExpansion;
  return combined.includes("[") && hasExpansion;
}
function bashText() {
  return { word: "", literal: "", output: "" };
}
function scanBashSubscript(input, start, depth, context, commands, span = BASH_SPANS.subscript, text = bashText()) {
  const end = scanBashSpan(input, start, depth, context, commands, span, false, text);
  if (typeof end === "number") {
    context.sinkBracket = true;
    if (bashEvaluatesExpansion(text, "arithmetic", context)) return { kind: "opaque", reason: "dynamic-execution" };
  }
  return end;
}
function scanBashSpan(input, start, depth, context, commands, span, allowBracket, text) {
  let nesting = 0;
  for (let index = start; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    const char = input[index];
    if (char === span.close && !nesting) return index;
    if (span.reject.includes(char) && !(char === "#" && /[\d$]/.test(input[index - 1] ?? "")))
      return { kind: "opaque", reason: "invalid-structure" };
    if (char === span.open && ++nesting + depth > MAX_SUBSTITUTION_DEPTH)
      return { kind: "opaque", reason: "invalid-structure" };
    if (char === span.close) nesting--;
    const unit = char === span.open || char === span.close ? void 0 : scanBashUnit(input, index, depth, context, commands, span.mode, allowBracket, text);
    if (typeof unit === "object") return unit;
    if (unit !== void 0) index = unit;
    else if (char === "\\" && (input[index + 1] === span.open || input[index + 1] === span.close)) {
      if (text) bashAppend(text, input.slice(index, index + 2));
      index++;
    } else if (text) bashAppend(text, char);
  }
  return span.close ? { kind: "opaque", reason: "unterminated-quote" } : input.length;
}
function scanBashNested(input, start, depth, context, commands, close, text) {
  const nested = scanBash(input, start, depth + 1, context, close, void 0, text);
  if (nested.kind === "opaque") return nested;
  commands.push(...nested.commands);
  return nested.end;
}
function bashOperator(input, index, operators) {
  let text = "";
  for (let cursor = index; text.length < 3 && cursor < input.length; cursor++) {
    if (input.startsWith("\\\n", cursor)) cursor++;
    else text += input[cursor];
  }
  const operator = operators.find((candidate) => text.startsWith(candidate));
  if (operator && !input.startsWith(operator, index)) return { kind: "opaque", reason: "invalid-structure" };
  return operator;
}
function scanBashDollarOrBacktick(input, start, depth, context, commands, quoted, allowBracket, text) {
  if (depth >= MAX_SUBSTITUTION_DEPTH) return { kind: "opaque", reason: "command-substitution" };
  if (input[start] === "`") return scanBashBacktick(input, start, depth + 1, context, commands, quoted, text);
  if (input.startsWith("$((", start)) {
    const end2 = scanBashArithmetic(input, start + 3, depth + 1, context, commands, BASH_SPANS.arithmetic);
    if (end2 !== void 0) return end2;
  }
  if (input.startsWith("$(", start)) return scanBashNested(input, start + 2, depth, context, commands, ")", text);
  const nofork = matchAt(NOFORK_OPEN_RE, input, start);
  if (nofork) return scanBashNested(input, start + nofork[0].length, depth, context, commands, "nofork", text);
  if (input.startsWith("${", start)) {
    const parameter = bashText();
    const end2 = scanBashParameter(input, start + 2, depth + 1, context, commands, quoted, parameter);
    const indirect = /^(?:\\\n)*!/.test(input.slice(start + 2)) || context.dialect !== "bash" && input[start + 2] === "(" && testAt(ZSH_SAFE_FLAGS_RE, input, start) && input.slice(start + 3, ZSH_SAFE_FLAGS_RE.lastIndex - 1).replace(ZSH_QUOTED_FLAG_ARG_RE, "").includes("P");
    if (indirect) {
      context.variableSink = true;
      if (bashEvaluatesExpansion(parameter, "binding", context)) return { kind: "opaque", reason: "dynamic-execution" };
    }
    if (text) {
      text.literal += parameter.literal;
      text.output += parameter.output;
    }
    return end2;
  }
  if (!allowBracket && context.dialect === "posix") return { kind: "opaque", reason: "command-substitution" };
  const expression = bashText();
  const end = scanBashSpan(
    input,
    start + 2,
    depth + 1,
    context,
    commands,
    BASH_SPANS.bracketArithmetic,
    true,
    expression
  );
  if (typeof end === "number" && bashEvaluatesExpansion(expression, "arithmetic", context))
    return { kind: "opaque", reason: "dynamic-execution" };
  return end;
}
function scanBashArithmetic(input, start, depth, context, commands, span) {
  const arithmetic = [];
  const text = bashText();
  const end = scanBashSpan(input, start, depth, context, arithmetic, span, true, text);
  if (typeof end === "object") return { kind: "opaque", reason: "invalid-structure" };
  const close = bashOperator(input, end, ["))"]);
  if (typeof close === "object") return close;
  if (!close) return void 0;
  if (bashEvaluatesExpansion(text, "arithmetic", context)) return { kind: "opaque", reason: "dynamic-execution" };
  commands.push(...arithmetic);
  return end + 1;
}
function scanBashBacktick(input, start, depth, context, commands, quoted, text) {
  let source = "";
  for (let index = start + 1; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    if (input[index] === "`") {
      const inner = scanBash(source, 0, depth, context, void 0, void 0, text);
      if (inner.kind === "opaque") return { kind: "opaque", reason: "command-substitution" };
      commands.push(...inner.commands);
      return index;
    }
    const next = input[index + 1] ?? "\0";
    if (input[index] === "\\" && ("$`\\\n".includes(next) || quoted && next === '"')) {
      index++;
      if (next !== "\n") source += next;
      continue;
    }
    source += input[index];
  }
  return { kind: "opaque", reason: "command-substitution" };
}
function scanBashParameter(input, start, depth, context, commands, quoted, text) {
  const nameStart = matchAt(PARAMETER_PREFIX_RE, input, start) ? PARAMETER_PREFIX_RE.lastIndex : start;
  let colon = testAt(PARAMETER_NAME_RE, input, nameStart) ? PARAMETER_NAME_RE.lastIndex : -1;
  const name = colon > nameStart ? input.slice(nameStart, colon).replace(/\\\n/g, "") : "";
  if (context.dialect !== "bash" && (/^(?:READ)?NULLCMD$/.test(name) || /^(?:(?:dis_)?(?:functions|[gs]?aliases)|options|commands)$/.test(name) && "[=:".includes(input[colon] ?? "")))
    return { kind: "opaque", reason: "dynamic-execution" };
  if (name === "PS4") context.evalSink = true;
  let evaluation;
  let wordOffset = 0;
  let literalOffset = 0;
  for (let index = start; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    const char = input[index];
    if (char === "}") {
      if (evaluation && bashEvaluatesExpansion(
        { word: text.word.slice(wordOffset), literal: text.literal.slice(literalOffset), output: text.output },
        evaluation,
        context
      ))
        return { kind: "opaque", reason: "dynamic-execution" };
      return index;
    }
    if (index === colon && !evaluation) {
      if (char === ":" && !"-=?+".includes(input[index + 1] ?? "")) evaluation = "arithmetic";
      if (char === "=" || char === ":" && input[index + 1] === "=") evaluation = "deferred";
      if (evaluation) {
        wordOffset = text.word.length;
        literalOffset = text.literal.length;
      }
    }
    if (char === "@") {
      if (testAt(PARAMETER_PROMPT_RE, input, index)) return { kind: "opaque", reason: "dynamic-execution" };
    }
    if (!quoted && context.dialect !== "bash" && char === "(" && index > start)
      return { kind: "opaque", reason: "dynamic-execution" };
    if (quoted && char === "'" && input[index - 1] === "$") {
      const ansi = bashAnsiQuote(input, index, context.dialect);
      if ("reason" in ansi) return ansi;
      text.literal += ansi.value;
    }
    const subscript = index === colon && char === "[";
    const unit = subscript ? scanBashSubscript(input, index + 1, depth, context, commands) : quoted && char === "'" ? scanBashSpan(input, index + 1, depth, context, commands, BASH_SPANS.parameterQuote, false, text) : quoted && char === '"' ? scanBashSpan(input, index + 1, depth, context, commands, BASH_SPANS.double, false, text) : scanBashUnit(input, index, depth, context, commands, quoted ? "quoted" : "word", false, text);
    if (typeof unit === "object") return unit;
    if (quoted && unit !== void 0 && input.startsWith("$(", index) && input.slice(index, unit + 1).includes("}"))
      return { kind: "opaque", reason: "command-substitution" };
    if (subscript || index === nameStart && input.startsWith("${", index) && unit !== void 0) {
      colon = matchAt(LINE_CONTINUATION_RE, input, Number(unit) + 1) ? LINE_CONTINUATION_RE.lastIndex : Number(unit) + 1;
    }
    if (unit !== void 0) index = unit;
    else bashAppend(text, char);
  }
  return { kind: "opaque", reason: "command-substitution" };
}
function scanBashConditional(input, start, depth, context, commands) {
  const words = [];
  let text = bashText();
  let wordStarted = false;
  let hasWord = false;
  let parenDepth = 0;
  let patternParenDepth = 0;
  const flushWord = () => {
    if (!hasWord) return;
    words.push(text);
    text = bashText();
    hasWord = false;
  };
  for (let index = start; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    const char = input[index];
    if (char === "\\" && input[index + 1] === "\n") {
      index++;
      continue;
    }
    if (!wordStarted) flushWord();
    const close = !wordStarted && char === "]" ? bashOperator(input, index, ["]]"]) : void 0;
    if (typeof close === "object") return close;
    if (close) {
      if (testAt(BRACE_CLOSE_AHEAD_RE, input, index + 2)) {
        if (parenDepth !== 0) return { kind: "opaque", reason: "invalid-structure" };
        const evaluated = words.some(
          (word, at) => words[at - 1]?.word === "-v" && bashEvaluatesExpansion(word, "binding", context) || (context.dialect !== "bash" && words[at - 1]?.word === "-t" || BASH_ARITHMETIC_COMPARISONS.has(words[at - 1]?.word ?? "") || BASH_ARITHMETIC_COMPARISONS.has(words[at + 1]?.word ?? "")) && bashEvaluatesExpansion(word, "arithmetic", context)
        );
        if (evaluated) return { kind: "opaque", reason: "dynamic-execution" };
        return index + 1;
      }
    }
    if (!wordStarted && char === "#") {
      const newline = input.indexOf("\n", index);
      if (newline < 0) return { kind: "opaque", reason: "invalid-structure" };
      index = newline;
      continue;
    }
    if (char === " " || char === "	" || char === "\n") {
      if (!patternParenDepth) wordStarted = false;
      continue;
    }
    if (char === ";") return { kind: "opaque", reason: "invalid-structure" };
    if (char === "(" || char === ")") {
      if (char === ")" && parenDepth === 0) return { kind: "opaque", reason: "invalid-structure" };
      const inPattern = patternParenDepth > 0 || char === "(" && ["=", "==", "!=", "=~"].includes(words.at(-1)?.word ?? "");
      parenDepth += char === "(" ? 1 : -1;
      if (inPattern) {
        patternParenDepth += char === "(" ? 1 : -1;
        wordStarted = true;
        hasWord = true;
        bashAppend(text, char);
        continue;
      }
      flushWord();
      words.push({ word: char, literal: "", output: "" });
      wordStarted = false;
      continue;
    }
    const unit = scanBashUnit(input, index, depth, context, commands, "word", true, text);
    if (typeof unit === "object") return unit;
    if (unit !== void 0) index = unit;
    if (unit === void 0 && !patternParenDepth && "&|<>".includes(char)) {
      flushWord();
      words.push({ word: char, literal: "", output: "" });
      wordStarted = false;
      continue;
    }
    wordStarted = true;
    hasWord = true;
    if (unit === void 0) bashAppend(text, char);
  }
  return { kind: "opaque", reason: "invalid-structure" };
}
function scanBashArrayOrPattern(input, start, depth, context, commands, mode) {
  if (depth > MAX_SUBSTITUTION_DEPTH) return { kind: "opaque", reason: "command-substitution" };
  const text = mode === "array" ? bashText() : void 0;
  let wordStarted = false;
  for (let index = start + 1; index < input.length; index++) {
    if (--context.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    const char = input[index];
    if (char === "\\" && input[index + 1] === "\n") {
      index++;
      continue;
    }
    if (text && (char === ")" || char === " " || char === "	" || char === "\n")) {
      bashEvaluatesExpansion(text, "deferred", context);
      text.literal = "";
      text.output = "";
    }
    if (char === ")") return index;
    if (mode === "array" && !wordStarted && char === "#") {
      const newline = input.indexOf("\n", index);
      if (newline < 0) return { kind: "opaque", reason: "command-substitution" };
      index = newline;
      continue;
    }
    if (char === " " || char === "	" || mode === "array" && char === "\n") {
      wordStarted = false;
      continue;
    }
    if (mode === "array" && wordStarted && char === "(" && context.dialect === "zsh" && testAt(ZSH_GLOB_QUALIFIER_RE, input, index)) {
      const end = ZSH_GLOB_QUALIFIER_RE.lastIndex - 1;
      if (text) text.literal += input.slice(index, end + 1);
      index = end;
      continue;
    }
    if (char === "\n" || char === ";" || char === "&" || mode === "array" && "|(".includes(char))
      return { kind: "opaque", reason: "command-substitution" };
    wordStarted = true;
    const unit = mode === "array" && char === "=" && input[index + 1] === "(" ? scanBashNested(input, index + 2, depth, context, commands, ")") : char === "(" ? scanBashArrayOrPattern(input, index, depth + 1, context, commands, mode) : char === "[" ? scanBashSubscript(input, index + 1, depth, context, commands) : scanBashUnit(input, index, depth, context, commands, "word", false, text);
    if (typeof unit === "object") return unit;
    if (unit !== void 0) index = unit;
    else if (text) text.literal += char;
  }
  return { kind: "opaque", reason: "command-substitution" };
}
function bashAnsiQuote(input, start, dialect, allowUnicode = true) {
  let value = "";
  for (let index = start + 1; index < input.length; index++) {
    if (input[index] === "'") return { value, end: index };
    if (input[index] !== "\\") {
      value += input[index];
      continue;
    }
    const escaped = input[++index];
    if (escaped === void 0) break;
    if (escaped in BASH_ANSI_ESCAPES) {
      value += BASH_ANSI_ESCAPES[escaped];
      continue;
    }
    const digits = escaped === "x" ? /^[\da-fA-F]{1,2}/.exec(input.slice(index + 1, index + 3))?.[0] : allowUnicode && escaped === "u" ? /^[\da-fA-F]{1,4}/.exec(input.slice(index + 1, index + 5))?.[0] : allowUnicode && escaped === "U" ? /^[\da-fA-F]{1,8}/.exec(input.slice(index + 1, index + 9))?.[0] : /[0-7]/.test(escaped) ? /^[0-7]{1,3}/.exec(input.slice(index, index + 3))?.[0] : void 0;
    if (digits) {
      const octal = /[0-7]/.test(escaped);
      const point = parseInt(digits, octal ? 8 : 16);
      if (point === 0 || point > 1114111 || point >= 55296 && point <= 57343)
        return { kind: "opaque", reason: "unsupported-escape" };
      value += String.fromCodePoint(point);
      index += digits.length - (octal ? 1 : 0);
      continue;
    }
    if (dialect === "posix" || dialect === "bash" && (escaped === "c" || !allowUnicode && /[uU]/.test(escaped)) || dialect === "zsh" && /[CMxuU]/.test(escaped))
      return { kind: "opaque", reason: "unsupported-escape" };
    value += dialect === "bash" ? `\\${escaped}` : escaped;
  }
  return { kind: "opaque", reason: "unterminated-quote" };
}
function bashHeredocDelimiter(input, start, tabs, dialect) {
  let delimiter = "";
  let dashDelimiter;
  let quoted = false;
  let quote;
  let end = start;
  let started = false;
  for (let index = start; index < input.length; index++) {
    const char = input[index];
    if (!started && /[ \t]/.test(char)) continue;
    if (!started && char === "#") return;
    if (!quote && /[ \t\n;&|()<>]/.test(char))
      return started ? { delimiter, dashDelimiter, quoted, tabs, end } : void 0;
    if (!quote && char === "$" && input.startsWith("\\\n", index + 1)) return;
    if (!quote && input.startsWith("$'", index)) {
      const literal = bashAnsiQuote(input, index + 1, dialect, false);
      if ("reason" in literal || literal.end !== input.indexOf("'", index + 2)) return;
      dashDelimiter = `${dashDelimiter ?? delimiter}$${input.slice(index + 2, literal.end)}`;
      delimiter += literal.value;
      quoted = true;
      started = true;
      index = literal.end;
      end = index;
      continue;
    }
    if (!quote && input.startsWith('$"', index)) return;
    if (char === quote) {
      quote = void 0;
      end = index;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      const next = input[index + 1];
      if (next === void 0) return;
      if (next === "\n") {
        index++;
        continue;
      }
      if (!quote || '$`"\\'.includes(next)) {
        quoted = true;
        started = true;
        const escaped = input[++index];
        if (dashDelimiter !== void 0) dashDelimiter += escaped;
        delimiter += escaped;
        end = index;
        continue;
      }
    }
    if (!quote && (char === "'" || char === '"')) {
      quote = char;
      quoted = true;
      started = true;
      end = index;
      continue;
    }
    if (dashDelimiter !== void 0) dashDelimiter += char;
    delimiter += char;
    started = true;
    end = index;
  }
  if (started && !quote) return { delimiter, dashDelimiter, quoted, tabs, end };
}
function bashHeredoc(input, start, delimiter) {
  const bodyStart = start;
  let lineStart = start;
  let line = "";
  let backslashes = 0;
  for (let index = start; index <= input.length; index++) {
    if (index < input.length && input[index] !== "\n") continue;
    const text = delimiter.tabs && start === lineStart ? input.slice(start, index).replace(/^\t+/, "") : input.slice(start, index);
    let run = 0;
    while (text[text.length - 1 - run] === "\\") run++;
    backslashes = run === text.length ? backslashes + run : run;
    const continued = !delimiter.quoted && backslashes % 2 === 1 && index < input.length;
    const maxLength = Math.max(delimiter.delimiter.length, delimiter.dashDelimiter?.length ?? 0);
    if (line.length <= maxLength) line += continued ? text.slice(0, -1) : text;
    if (continued) {
      backslashes--;
      start = index + 1;
      continue;
    }
    if (delimiter.dashDelimiter !== void 0 && line === delimiter.dashDelimiter) return;
    if (line === delimiter.delimiter) {
      if (start > lineStart && input.slice(index + 1).includes(delimiter.delimiter)) return;
      return { source: input.slice(bodyStart, lineStart), end: index };
    }
    line = "";
    backslashes = 0;
    start = index + 1;
    lineStart = start;
  }
}
function scanPowerShell(input) {
  if (input.length > MAX_INPUT_LENGTH) return { kind: "opaque", reason: "invalid-structure" };
  if (/[\0\u0085\u2013-\u2015\u2018-\u201e\ufeff]/.test(input)) return { kind: "opaque", reason: "invalid-structure" };
  const result = scanPowerShellList(input, 0, 0, { remaining: MAX_INPUT_LENGTH * MAX_SUBSTITUTION_DEPTH });
  if (result.kind === "opaque") return result;
  return { kind: "scanned", commands: result.commands };
}
function scanPowerShellList(input, start, depth, budget, close, hash = false, skipped) {
  if (depth >= MAX_SUBSTITUTION_DEPTH || budget.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
  const commands = [];
  const nestedCommands = [];
  const words = [];
  const rawWords = [];
  const wordEnds = [];
  const initialExpression = hash === true || hash === "clause";
  const initialClause = hash === "clause" || hash === "switch" ? "member" : void 0;
  let segment = start;
  let word = "";
  let started = false;
  let wordStart = start;
  let quote;
  let standalone = false;
  let expression = initialExpression;
  let clause = initialClause;
  let after;
  let indexable = false;
  let memberChainStart;
  let hasMemberAccess = false;
  let hasFileRedirect = false;
  let stopParsing = false;
  let commandEnd = start;
  let statementHead = true;
  let invalid = false;
  let redirectTarget = false;
  let dangling = false;
  let invocation = false;
  const previousWord = () => started ? word : words.at(-1) ?? "";
  const afterMemberOperator = () => indexable === "member" && /[.:]$/.test(previousWord());
  const resetMember = () => {
    indexable = false;
    memberChainStart = void 0;
    hasMemberAccess = false;
  };
  const finishWord = (end) => {
    if (!started) return;
    if (word === "--%" && words.length > 0 && !expression && !clause && !redirectTarget && !/['"]/.test(input[wordStart]) && !rawWords.at(-1)?.endsWith(",") && !POWERSHELL_PARAMETER_COLON_RE.test(rawWords.at(-1) ?? ""))
      stopParsing = true;
    if (!redirectTarget) {
      if (!words.length && !invocation) segment = wordStart;
      words.push(word);
      rawWords.push(input.slice(wordStart, end));
      wordEnds.push(end);
      dangling = false;
    }
    commandEnd = end;
    redirectTarget = false;
    word = "";
    started = false;
  };
  const finishCommand = (end, required = false) => {
    finishWord(end);
    if (words.length && (!expression && !clause || hasFileRedirect))
      commands.push({
        resource: input.slice(segment, commandEnd).trimEnd(),
        words: [...words],
        rawWords: [...rawWords],
        wordEnds: wordEnds.map((value) => value - segment),
        ...statementHead && !invocation && !expression && !clause ? { statementHead: true } : {}
      });
    else if (!expression && !clause && invocation || required && !words.length && !nestedCommands.length || clause !== void 0 && clause !== "member")
      invalid = true;
    if (redirectTarget) invalid = true;
    commands.push(...nestedCommands.splice(0));
    words.length = 0;
    rawWords.length = 0;
    wordEnds.length = 0;
    redirectTarget = false;
    hasFileRedirect = false;
    invocation = false;
    expression = initialExpression;
    clause = initialClause;
    after = void 0;
    resetMember();
    stopParsing = false;
  };
  let index = start;
  for (; index < input.length; index++) {
    if (--budget.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    if (skipped?.has(index)) continue;
    const char = input[index];
    const inExpression = expression && !redirectTarget;
    const atBoundary = !started || !inExpression && word.endsWith(",");
    if (!started) wordStart = index;
    if (stopParsing) {
      const stop = powerShellStopParsing(input, index, skipped);
      const text = input.slice(index, stop).trim();
      if (text) {
        wordStart = index + input.slice(index, stop).search(/\S/);
        word = text;
        started = true;
        finishWord(wordStart + text.length);
      }
      stopParsing = false;
      index = stop - 1;
      continue;
    }
    if (quote) {
      let nextQuote = index + 1;
      while (skipped?.has(nextQuote)) nextQuote++;
      if (char === quote && input[nextQuote] === quote) {
        word += quote;
        index = nextQuote;
      } else if (char === quote) {
        quote = void 0;
        if (standalone) {
          finishWord(index + 1);
          indexable = "closed";
        }
      } else if (quote === '"' && char === "`") {
        const escape = powerShellEscape(input, index, false, skipped);
        if (!escape) return { kind: "opaque", reason: "unterminated-escape" };
        word += escape.value;
        index = escape.end;
      } else if (quote === '"' && char === "$" && input[index + 1] === "{") {
        const end = powerShellBracedVariable(input, index, skipped);
        if (end === void 0) return { kind: "opaque", reason: "invalid-structure" };
        word += input.slice(index, end + 1);
        index = end;
      } else if (quote === '"' && char === "$" && input[index + 1] === "(") {
        const sub = powerShellSubExpression(input, index + 2, false, budget, skipped);
        if (!sub) return { kind: "opaque", reason: "invalid-structure" };
        const result = scanPowerShellList(input, index + 2, depth + 1, budget, ")", false, sub.skipped);
        if (result.kind === "opaque") return result;
        nestedCommands.push(...result.commands);
        const end = sub.rawEnd !== void 0 && sub.rawEnd > result.end ? sub.rawEnd : result.end;
        word += input.slice(index, end + 1);
        index = end;
      } else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      if (!started && words.length === 0 && !invocation) expression = true;
      quote = char;
      const dynamicMember = afterMemberOperator();
      standalone = atBoundary || expression && !redirectTarget || dynamicMember;
      if (dynamicMember) hasMemberAccess = true;
      else if (standalone) {
        memberChainStart = index;
        hasMemberAccess = false;
      } else resetMember();
      started = true;
      continue;
    }
    if (char === "`") {
      const escape = powerShellEscape(input, index, atBoundary || inExpression, skipped);
      if (!escape) return { kind: "opaque", reason: "unterminated-escape" };
      const rawSpace = /\s/.test(input[index + 1] ?? "");
      if ((inExpression || atBoundary) && started && rawSpace) finishWord(index);
      else if (!atBoundary || !rawSpace) {
        started = true;
        if (!(indexable === "member" && /[\p{L}\p{Nl}\d_]/u.test(escape.value))) resetMember();
        word += escape.value;
      }
      index = escape.end;
      continue;
    }
    if (!started && words.length > 0 && !expression && !clause && !redirectTarget && testAt(POWERSHELL_STOP_PARSING_RE, input, index)) {
      word = "--%";
      started = true;
      finishWord(index + 3);
      index += 2;
      continue;
    }
    if (char === "<" && input[index + 1] === "#" && (atBoundary || inExpression || indexable === "member")) {
      const memberOperator = afterMemberOperator();
      if (started) finishWord(index);
      const end = input.indexOf("#>", index + 2);
      if (end < 0) return { kind: "opaque", reason: "invalid-structure" };
      if (!memberOperator) resetMember();
      index = end + 1;
      continue;
    }
    if (char === "#" && (atBoundary || indexable === "member" || inExpression && !(close === "]" && /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\d_.#+`\\]*$/u.test(word)))) {
      const prev = previousWord();
      const memberOperator = afterMemberOperator();
      if (clause && clause !== "member" || prev.endsWith(",") || memberOperator) finishWord(index);
      else if (words.length || started || invocation) finishCommand(index);
      statementHead = !dangling;
      const endings = [input.indexOf("\n", index), input.indexOf("\r", index)].filter((ending) => ending >= 0);
      const newline = endings.length > 0 ? Math.min(...endings) : -1;
      if (newline === -1) {
        index = input.length;
        break;
      }
      index = input[newline] === "\r" && input[newline + 1] === "\n" ? newline + 1 : newline;
      continue;
    }
    if (inExpression && started && (char === ">" || char === "*" && input[index + 1] === ">")) finishWord(index);
    const redirect = !started && (char === ">" || char === "*" || /\d/.test(char) && (words.length > 0 || testAt(POWERSHELL_MERGE_REDIRECT_RE, input, index))) ? powerShellRedirect(input, index) : void 0;
    if (redirect === false) return { kind: "opaque", reason: "invalid-redirect" };
    if (redirect) {
      if (redirectTarget || words.length === 0 || clause && clause !== "member")
        return { kind: "opaque", reason: "invalid-redirect" };
      redirectTarget = !redirect.includes("&");
      if (redirectTarget) hasFileRedirect = true;
      resetMember();
      index += redirect.length - 1;
      commandEnd = index + 1;
      continue;
    }
    if (!started && !words.length && !invocation && !expression && !clause && char === ":") {
      const label = matchAt(POWERSHELL_LABEL_RE, input, index);
      if (label) {
        index += label[0].length - 1;
        continue;
      }
    }
    if (!started && !invocation && !clause && (!words.length ? !expression : words.every((item) => item.startsWith("["))) && /[A-Za-z]/.test(char)) {
      const keyword = matchAt(POWERSHELL_KEYWORD_RE, input, index)?.[0]?.toLowerCase();
      if (keyword && (words.length > 0 ? keyword === "param" && testAt(POWERSHELL_PARAM_RE, input, index) || keyword === "class" || keyword === "enum" : keyword === "param" && testAt(POWERSHELL_PARAM_RE, input, index) || keyword === "foreach" && testAt(POWERSHELL_FOREACH_RE, input, index) || keyword === "until" && after === "do" || (keyword === "else" || keyword === "elseif") && after === "if" || (keyword === "catch" || keyword === "finally") && after === "try" || /^(?:if|for|while|do|switch|function|filter|workflow|parallel|sequence|configuration|try|begin|process|end|clean|trap|class|enum|data|dynamicparam|using|break|continue)$/.test(
        keyword
      ))) {
        expression = /^(?:class|enum|break|continue)$/.test(keyword);
        clause = keyword === "using" || keyword === "break" || keyword === "continue" ? "member" : keyword === "param" || keyword === "until" || keyword === "while" && after === "do" ? "paren" : keyword === "do" ? "do" : keyword === "if" || keyword === "elseif" ? "if" : keyword === "try" || keyword === "catch" ? "try" : keyword === "switch" ? "switch" : keyword === "class" || keyword === "enum" ? "clause" : "block";
        after = void 0;
        index += keyword.length - 1;
        continue;
      }
      if (!words.length && keyword && /^(?:return|throw|exit)$/.test(keyword)) {
        after = void 0;
        index += keyword.length - 1;
        continue;
      }
    }
    const assign = inExpression && !clause && (char === "=" || /[-+*/%]/.test(char) && input[index + 1] === "=");
    if (assign || inExpression && close === ")" && !started && testAt(POWERSHELL_IN_RE, input, index)) {
      if (assign) finishWord(index);
      words.length = 0;
      rawWords.length = 0;
      wordEnds.length = 0;
      expression = false;
      hasFileRedirect = false;
      resetMember();
      if (!assign || char !== "=") index++;
      continue;
    }
    if (atBoundary && char === "@" && !testAt(POWERSHELL_AT_OPENER_RE, input, index + 1))
      return { kind: "opaque", reason: "invalid-structure" };
    if (atBoundary && char === "@" && (input[index + 1] === "'" || input[index + 1] === '"')) {
      if (started) finishWord(index);
      wordStart = index;
      const literal = powerShellHereString(input, index, depth, budget, skipped);
      if (literal.kind === "opaque") return literal;
      if (!words.length && !invocation) expression = true;
      nestedCommands.push(...literal.commands);
      word = literal.source;
      started = true;
      index = literal.end;
      finishWord(index + 1);
      memberChainStart = wordStart;
      hasMemberAccess = false;
      indexable = "closed";
      continue;
    }
    if (char === "$" && input[index + 1] === "{") {
      const end = powerShellBracedVariable(input, index, skipped);
      if (end === void 0) return { kind: "opaque", reason: "invalid-structure" };
      if (!started && !words.length && !invocation && hash !== "switch") expression = true;
      const dynamicMember = afterMemberOperator();
      if (dynamicMember) {
        indexable = "closed";
        hasMemberAccess = true;
      } else if (atBoundary) {
        memberChainStart = index;
        hasMemberAccess = false;
        indexable = "closed";
      } else resetMember();
      word += input.slice(index, end + 1);
      started = true;
      index = end;
      if (expression && !redirectTarget && input[index + 1] !== "[") finishWord(index + 1);
      continue;
    }
    const opener = (char === "$" || atBoundary && char === "@") && input[index + 1] === "(" ? index + 1 : atBoundary && char === "@" && input[index + 1] === "{" ? index + 1 : char === "(" || char === "{" || char === "[" && (inExpression || Boolean(indexable) || !started && !invocation && (!words.length || clause === "block" || clause === "try")) ? index : void 0;
    if (opener !== void 0) {
      const tokenIndex = index;
      const openChar = input[opener];
      const dynamicMemberOpener = afterMemberOperator();
      const priorIndexable = Boolean(indexable);
      const isMethodCall = char === "(" && opener === tokenIndex && memberChainStart !== void 0 && (indexable === "member" && started && !/[.:]$/.test(word) || indexable === "closed" && !started && hasMemberAccess);
      const standaloneBlock = atBoundary || inExpression || char === "(" || openChar === "{";
      const blockClose = openChar === "(" ? ")" : openChar === "[" ? "]" : "}";
      const blockHash = openChar === "[" ? true : char === "@" && openChar === "{" ? true : clause === "switch" && openChar === "{" ? "switch" : clause === "clause" && openChar === "{" ? "clause" : close === "]" && char === "(" && started ? "clause" : false;
      if (started && (char === "{" || char === "(" || char === "@" && atBoundary)) {
        finishWord(index);
        if (stopParsing) {
          index--;
          continue;
        }
        wordStart = index;
      }
      if (!started && !words.length && !invocation) expression = true;
      const result = scanPowerShellList(input, opener + 1, depth + 1, budget, blockClose, blockHash, skipped);
      if (result.kind === "opaque") return result;
      nestedCommands.push(...result.commands);
      started = true;
      word += input.slice(index, result.end + 1);
      index = result.end;
      if (isMethodCall && memberChainStart !== void 0) {
        finishWord(index + 1);
        const callResource = input.slice(memberChainStart, result.end + 1);
        const head = input.slice(memberChainStart, opener);
        const args = input.slice(opener, result.end + 1);
        nestedCommands.push({
          resource: callResource,
          words: [head, args],
          rawWords: [head, args],
          wordEnds: [head.length, callResource.length]
        });
        indexable = "closed";
        hasMemberAccess = false;
      } else if (openChar === "[") {
        indexable = "closed";
        if (!priorIndexable) memberChainStart = tokenIndex;
        if (input[index + 1] !== "[") finishWord(index + 1);
      } else if (standaloneBlock) {
        finishWord(index + 1);
        indexable = "closed";
        if (!dynamicMemberOpener) memberChainStart = tokenIndex;
        hasMemberAccess = dynamicMemberOpener;
      }
      if (clause === "paren" && char === "(" || clause && clause !== "paren" && char === "{") {
        const completed = clause === "do" || clause === "if" || clause === "try" ? clause : void 0;
        clause = "member";
        finishCommand(index + 1);
        after = completed;
      }
      continue;
    }
    if (char === close) break;
    if (char === "}" || char === ")" || char === "]" && inExpression)
      return { kind: "opaque", reason: "invalid-structure" };
    if (!started && words.length === 0 && (char === "&" && input[index + 1] !== "&" || char === "." && (!input[index + 1] || /[\s"'$(),;{|}&]/.test(input[index + 1])))) {
      if (invocation) return { kind: "opaque", reason: "invalid-structure" };
      segment = index;
      invocation = true;
      after = void 0;
      continue;
    }
    if (/\s/.test(char) && char !== "\n" && char !== "\r") {
      const memberOperator = afterMemberOperator();
      finishWord(index);
      if (!memberOperator) resetMember();
      continue;
    }
    const next = input[index + 1];
    const separator = char === "\r" && next === "\n" ? char + next : char === "&" && next === "&" || char === "|" && next === "|" ? char + next : char === ";" || char === "|" || char === "&" || char === "\n" || char === "\r" ? char : void 0;
    if (separator) {
      if (close === "]" && (separator === ";" || separator === "|" || separator === "||" || separator === "&&" || separator === "&"))
        return { kind: "opaque", reason: "invalid-structure" };
      if (separator === "\n" || separator === "\r" || separator === "\r\n") {
        const prev = previousWord();
        const memberOperator = afterMemberOperator();
        if (clause && clause !== "member" || prev.endsWith(",") || memberOperator) {
          finishWord(index);
          index += separator.length - 1;
          if (!memberOperator) resetMember();
          continue;
        }
        if (!started && !words.length && !invocation) {
          index += separator.length - 1;
          resetMember();
          continue;
        }
      }
      finishCommand(index, dangling || ![";", "\n", "\r", "\r\n"].includes(separator));
      dangling = ![";", "&", "\n", "\r", "\r\n"].includes(separator);
      statementHead = !dangling;
      index += separator.length - 1;
      continue;
    }
    if (!started && !words.length && !invocation && hash !== "switch" && testAt(POWERSHELL_EXPRESSION_RE, input, index))
      expression = true;
    if ((atBoundary || afterMemberOperator()) && char === "$") {
      if (testAt(POWERSHELL_INDEXABLE_VAR_RE, input, index + 1)) {
        if (afterMemberOperator()) hasMemberAccess = true;
        else {
          memberChainStart = index;
          hasMemberAccess = false;
        }
        indexable = "variable";
      } else resetMember();
    } else if (indexable === "closed") {
      indexable = char === "." && input[index + 1] !== "." && (!/\s/.test(input[index + 1] ?? "") || inExpression) || !started && char === ":" && input[index + 1] === ":" || !started && char === "?" && input[index + 1] === "." && input[index + 2] !== "." && (!/\s/.test(input[index + 2] ?? "") || inExpression) ? "member" : !started && char === "?" && input[index + 1] === "[" ? "closed" : false;
      if (indexable === "member") hasMemberAccess = true;
      else if (!indexable) resetMember();
    } else if (indexable === "variable") {
      indexable = char === "." && input[index + 1] !== "." && (!/\s/.test(input[index + 1] ?? "") || inExpression) || char === ":" && input[index + 1] === ":" ? "member" : char === "." && input[index + 1] === "." || !/[\p{L}\p{Nl}\d_:?]/u.test(char) ? false : "variable";
      if (indexable === "member") hasMemberAccess = true;
      else if (!indexable) resetMember();
    } else if (indexable === "member") {
      indexable = char === "." && input[index + 1] === "." ? false : char === "." && (!/\s/.test(input[index + 1] ?? "") || inExpression) || char === ":" && (input[index + 1] === ":" || input[index - 1] === ":") || char === "?" && input[index + 1] === "." && input[index + 2] !== "." || /[\p{L}\p{Nl}\d_]/u.test(char) ? "member" : false;
      if (!indexable) resetMember();
    }
    after = void 0;
    started = true;
    dangling = false;
    word += char;
  }
  if (close !== void 0 && input[index] !== close) return { kind: "opaque", reason: "invalid-structure" };
  if (quote) return { kind: "opaque", reason: "unterminated-quote" };
  finishCommand(index);
  if (redirectTarget || invalid || dangling) return { kind: "opaque", reason: "invalid-structure" };
  if (commands.some((command) => !command.words[0])) return { kind: "opaque", reason: "dynamic-command-name" };
  return { kind: "scanned", commands, end: index };
}
const POWERSHELL_STOP_PARSING_RE = /--%(?=$|[\s;|&(){}])/y;
const POWERSHELL_PARAMETER_COLON_RE = /^-[\p{L}\p{Nl}_?][\p{L}\p{Nl}\d_?-]*:$/u;
const POWERSHELL_MERGE_REDIRECT_RE = /\d>&/y;
const POWERSHELL_LABEL_RE = /:[A-Za-z_]\w*(?=\s*(?:while|for|foreach|do|switch)(?=$|[\s&(),;{|}]))/iy;
const POWERSHELL_KEYWORD_RE = /[A-Za-z]+(?=$|[\s&(),;{|}])/y;
const POWERSHELL_FOREACH_RE = /foreach\s*\(/isy;
const POWERSHELL_PARAM_RE = /param\s*\(/isy;
const POWERSHELL_IN_RE = /in(?=$|[\s&(),;{|}])/iy;
const POWERSHELL_AT_OPENER_RE = /[({'"\p{L}\p{Nl}\d_?]/uy;
const POWERSHELL_INDEXABLE_VAR_RE = /(?::[\p{L}\p{Nl}\d_?]+|[\p{L}\p{Nl}\d_][\p{L}\p{Nl}\d_?]*)/uy;
const POWERSHELL_HERE_HEADER_RE = /@['"][^\S\r\n]*(?:\r\n|\r|\n)/y;
const POWERSHELL_UNICODE_ESCAPE_RE = /u\{([0-9a-f]{1,6})\}/iy;
const POWERSHELL_EXPRESSION_RE = /(?:!*(?:\+\+|--|[+-])?\$(?:\{|(?:\?|\$|\^)(?=$|[\s;|&(){},#>])|:[\p{L}\p{Nl}\d_?]+|[\p{L}\p{Nl}\d_][\p{L}\p{Nl}\d_?]*(?::[\p{L}\p{Nl}\d_?]+)?)|!(?![\p{L}\p{Nl}_.\d])|\+(?![=\p{L}\p{Nl}_.\d])|--(?!=)|-(?![=\p{L}\p{Nl}\d_?.])|,(?!\s*$)|!*[+-]?(?:0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+(?:\.(?!\.)\d*|(?!\.(?!\.)))|\.\d+)(?:[eE][+-]?\d+)?)(?:[dDlLnN]|[uU][sSyYlL]?|[sSyY])?(?:[kKmMgGtTpP][bB])?(?=$|[\s!#%&()*+,\-/.;<=>\]|{}])|-(?:not|bnot|join|[ic]?split)(?![\p{L}\p{Nl}]))/iuy;
const POWERSHELL_ESCAPES = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  e: "\x1B",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "	",
  v: "\v"
};
function matchAt(regex, input, index) {
  regex.lastIndex = index;
  return regex.exec(input);
}
function testAt(regex, input, index) {
  regex.lastIndex = index;
  return regex.test(input);
}
function powerShellEscape(input, start, lineContinuation = false, skipped) {
  let next = start + 1;
  while (skipped?.has(next)) next++;
  const char = input[next];
  if (char === void 0) return;
  if (char === "\r" || char === "\n")
    return {
      value: lineContinuation && char === "\r" && input[next + 1] === "\n" ? "\r\n" : char,
      end: next + (lineContinuation && char === "\r" && input[next + 1] === "\n" ? 1 : 0)
    };
  if (char === "u" && input[next + 1] === "{") {
    const code = matchAt(POWERSHELL_UNICODE_ESCAPE_RE, input, next);
    if (!code || Number.parseInt(code[1], 16) > 1114111) return;
    return { value: String.fromCodePoint(Number.parseInt(code[1], 16)), end: next + code[0].length - 1 };
  }
  return { value: POWERSHELL_ESCAPES[char] ?? char, end: next };
}
function powerShellBracedVariable(input, start, skipped) {
  for (let index = start + 2; index < input.length; index++) {
    if (skipped?.has(index)) continue;
    if (input[index] === "`") {
      const escape = powerShellEscape(input, index, false, skipped);
      if (!escape) return;
      index = escape.end;
      continue;
    }
    if (input[index] === "}") return index > start + 2 ? index : void 0;
  }
}
function powerShellSubExpression(input, start, hereString, budget, skipped) {
  const nextSkipped = new Set(skipped);
  let depth = 1;
  let rawEnd;
  for (let index = start; index < input.length; index++) {
    if (--budget.remaining < 0) return;
    if (nextSkipped.has(index)) continue;
    const char = input[index];
    if (char === "(") depth++;
    else if (char === ")") {
      if (--depth === 0 && rawEnd === void 0) rawEnd = index;
    } else if (!hereString && (char === '"' || char === "`")) {
      let next = index + 1;
      while (nextSkipped.has(next)) next++;
      if (input[next] === '"') {
        nextSkipped.add(index);
        index = next;
      }
    }
  }
  return { skipped: nextSkipped, rawEnd };
}
function powerShellStopParsing(input, start, skipped) {
  let quoted = false;
  for (let index = start; index < input.length; index++) {
    if (skipped?.has(index)) continue;
    if (input[index] === '"') quoted = !quoted;
    if (input[index] === "\r" || input[index] === "\n" || (input[index] === "|" || input[index] === "&" && input[index + 1] === "&") && !quoted)
      return index;
  }
  return input.length;
}
function powerShellHereString(input, start, depth, budget, skipped) {
  const header = matchAt(POWERSHELL_HERE_HEADER_RE, input, start);
  if (!header) return { kind: "opaque", reason: "unterminated-quote" };
  const quote = input[start + 1];
  const body = start + header[0].length;
  const commands = [];
  let lineStart = true;
  for (let index = body; index < input.length; index++) {
    if (--budget.remaining < 0) return { kind: "opaque", reason: "invalid-structure" };
    if (skipped?.has(index)) continue;
    if (lineStart && input[index] === quote && input[index + 1] === "@") {
      const end = index > body && input[index - 1] === "\n" && input[index - 2] === "\r" ? index - 2 : index > body ? index - 1 : index;
      return { kind: "scanned", commands, source: input.slice(body, end), end: index + 1 };
    }
    if (quote === '"') {
      if (input[index] === "`") {
        const escape = powerShellEscape(input, index, false, skipped);
        if (!escape) return { kind: "opaque", reason: "unterminated-escape" };
        index = escape.end;
        lineStart = false;
        continue;
      }
      if (input[index] === "$" && input[index + 1] === "{") {
        const end = powerShellBracedVariable(input, index, skipped);
        if (end === void 0) return { kind: "opaque", reason: "invalid-structure" };
        index = end;
        lineStart = false;
        continue;
      }
      if (input[index] === "$" && input[index + 1] === "(") {
        const sub = powerShellSubExpression(input, index + 2, true, budget, skipped);
        if (!sub) return { kind: "opaque", reason: "invalid-structure" };
        const result = scanPowerShellList(input, index + 2, depth + 1, budget, ")", false, sub.skipped);
        if (result.kind === "opaque") return result;
        commands.push(...result.commands);
        index = sub.rawEnd !== void 0 && sub.rawEnd > result.end ? sub.rawEnd : result.end;
        lineStart = false;
        continue;
      }
    }
    lineStart = input[index] === "\r" || input[index] === "\n";
  }
  return { kind: "opaque", reason: "unterminated-quote" };
}
function powerShellRedirect(input, index) {
  let cursor = index;
  if (input[cursor] === "*") cursor++;
  else while (/\d/.test(input[cursor] ?? "")) cursor++;
  if (input[cursor] !== ">") return;
  cursor++;
  if (input[cursor] === ">") cursor++;
  if (input[cursor] === "&") {
    cursor++;
    while (/\d/.test(input[cursor] ?? "")) cursor++;
  }
  const redirect = input.slice(index, cursor);
  return /^(?:(?:[1-6]|\*)?>>?|[2-6*]>&1)$/.test(redirect) ? redirect : false;
}
export {
  scan,
  scanPowerShell
};
