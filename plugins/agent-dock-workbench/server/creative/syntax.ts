import { createHighlighterCoreSync, type HighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import javascript from "@shikijs/langs/javascript";
import typescript from "@shikijs/langs/typescript";
import jsx from "@shikijs/langs/jsx";
import tsx from "@shikijs/langs/tsx";
import json from "@shikijs/langs/json";
import python from "@shikijs/langs/python";
import bash from "@shikijs/langs/bash";
import css from "@shikijs/langs/css";
import html from "@shikijs/langs/html";
import yaml from "@shikijs/langs/yaml";
import sql from "@shikijs/langs/sql";
import go from "@shikijs/langs/go";
import rust from "@shikijs/langs/rust";
import java from "@shikijs/langs/java";
import light from "@shikijs/themes/github-light";
import dark from "@shikijs/themes/github-dark";

let highlighter: HighlighterCore | undefined;
export function syntaxRuns(code: string, language: string, appearance: "light" | "dark") {
  const plain = [{ text: code, code: true }];
  if (!language || code.length > 20000 || code.split("\n").some((line) => line.length > 2000))
    return plain;
  try {
    highlighter ??= createHighlighterCoreSync({
      engine: createJavaScriptRegexEngine({ forgiving: true }),
      langs: [
        javascript,
        typescript,
        jsx,
        tsx,
        json,
        python,
        bash,
        css,
        html,
        yaml,
        sql,
        go,
        rust,
        java,
      ],
      themes: [light, dark],
    });
    const lines = highlighter.codeToTokensBase(code, {
      lang: language,
      theme: appearance === "dark" ? "github-dark" : "github-light",
    });
    return lines.flatMap((line, index) => {
      const runs = line.map((token) => ({
        text: token.content,
        code: true,
        color: /^#[\da-f]{6}$/i.test(token.color ?? "") ? token.color : undefined,
        italic: !!((token.fontStyle ?? 0) & 1),
        bold: !!((token.fontStyle ?? 0) & 2),
      }));
      if (index)
        runs.unshift({ text: "\n", code: true, color: undefined, italic: false, bold: false });
      return runs;
    });
  } catch {
    return plain;
  }
}
