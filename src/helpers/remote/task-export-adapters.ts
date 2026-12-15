/** Portable C++ adapters for Polygon's native grader/interactor pipeline. */
export function cppString(value: string): string {
  const bytes = Buffer.from(value);
  return `std::string("${Array.from(bytes, b => `\\x${b.toString(16).padStart(2, '0')}`).join('')}", ${bytes.length})`;
}

export const envelopeRuntime = String.raw`
#include <fstream>
#include <sstream>
#include <cstdio>
#include <cmath>
#include <cstdarg>
struct PolymanData { std::string input, jury; };
PolymanData polyman_load(const char* path) {
    std::ifstream f(path, std::ios::binary);
    std::string magic; size_t a = 0, b = 0;
    if (!(f >> magic >> a >> b) || magic != "POLYMAN_EXPORT_V1" ||
        a > 67108864 || b > 67108864) quitf(_fail, "Invalid export envelope");
    if (f.get() == '\r') { if (f.get() != '\n') quitf(_fail, "Invalid envelope EOL"); }
    PolymanData data;
    // saveTest normalizes line endings. Decode hex to preserve original bytes.
    auto read = [&](size_t n) {
        std::string s;
        for (size_t i = 0; i < n; ++i) {
            char x = 0, y = 0; f >> x >> y;
            auto hex = [](char c) -> int {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                return -1;
            };
            if (!f || hex(x) < 0 || hex(y) < 0) quitf(_fail, "Truncated export envelope");
            s.push_back(char(hex(x) * 16 + hex(y)));
        }
        return s;
    };
    data.input = read(a); data.jury = read(b); return data;
}
FILE* polyman_stream(const std::string& s) {
    FILE* f = std::tmpfile();
    if (!f || std::fwrite(s.data(), 1, s.size(), f) != s.size())
        quitf(_fail, "Cannot initialize jury stream");
    std::rewind(f); return f;
}
`;

/** Keep jury hints in private inputs; Polygon generates its own answer file. */
export function checkerAdapter(source: string, enveloped: boolean): string {
  return `#include "testlib.h"\n${enveloped ? envelopeRuntime : ''}
${
  enveloped
    ? String.raw`
void polyman_registerCmd(int argc, char** argv) {
    registerTestlibCmd(argc, argv);
    auto data = polyman_load(argv[1]);
    inf.init(polyman_stream(data.input), _input);
    ans.init(polyman_stream(data.jury), _answer);
}
#define registerTestlibCmd polyman_registerCmd
`
    : ''
}
void polyman_checkerPoints(double fraction, const char*, ...) {
    if (!std::isfinite(fraction) || fraction < 0 || fraction > 1)
        quitf(_fail, "Invalid local checker fraction");
    if (fraction == 1) quitf(_ok, "Full score");
    if (fraction == 0) quitf(_wa, "Zero score");
    quitp(fraction * 100.0, "Partial score");
}
#define quitp polyman_checkerPoints
${source}
`;
}

export function interactorAdapter(source: string, enveloped: boolean): string {
  return `#include "testlib.h"\n${enveloped ? envelopeRuntime : ''}
#include <cmath>
${
  enveloped
    ? String.raw`
void polyman_registerInteraction(int argc, char** argv) {
    std::vector<char*> args(argv, argv + argc);
    if (args.size() < 4) args.push_back(argv[1]); else args[3] = argv[1];
    registerInteraction(int(args.size()), args.data());
    auto data = polyman_load(argv[1]);
    inf.init(polyman_stream(data.input), _input);
    ans.init(polyman_stream(data.jury), _answer);
}
#define registerInteraction polyman_registerInteraction
`
    : ''
}
void polyman_interactorQuitf(TResult verdict, const char* message, ...) {
    if (verdict == _ok) tout << "\\nPOLYMAN_SCORE 1\\n";
    quitf(verdict, "%s", message);
}
void polyman_interactorPoints(double fraction, const char*, ...) {
    if (!std::isfinite(fraction) || fraction < 0 || fraction > 1)
        quitf(_fail, "Invalid local interactor fraction");
    tout.precision(17); tout << "\\nPOLYMAN_SCORE " << fraction << '\\n';
    quitf(_ok, "Interaction completed");
}
#define quitf polyman_interactorQuitf
#define quitp polyman_interactorPoints
${source}
`;
}

export function transcriptChecker(): string {
  return `#include "testlib.h"
#include <cmath>
int main(int argc, char** argv) {
    registerTestlibCmd(argc, argv);
    std::string token; double score = -1;
    while (!ouf.seekEof()) { token = ouf.readToken(); if (token == "POLYMAN_SCORE") score = ouf.readDouble(); }
    if (!std::isfinite(score) || score < 0 || score > 1) quitf(_fail, "Missing interaction score");
    if (score == 1) quitf(_ok, "Correct");
    if (score == 0) quitf(_wa, "Zero score");
    quitp(score * 100.0, "Partial score");
}
`;
}

export function communicationManager(enveloped: boolean): string {
  return `#include "testlib.h"\n${enveloped ? envelopeRuntime : ''}
int main(int argc, char** argv) {
    // The jury answer does not exist yet during generation of model outputs.
    registerInteraction(3, argv);
    ${enveloped ? 'auto data = polyman_load(argv[1]); std::string input = data.input;' : 'std::ifstream f(argv[1]); std::string input((std::istreambuf_iterator<char>(f)), {});'}
    std::cout << "0\\n" << input << std::flush;
    std::string message; char c;
    while (std::cin.get(c)) {
        if (message.size() >= 67108864) quitf(_wa, "Message too large");
        message += c;
    }
    // Only the manager controls the phase prefix; the secret is not relayed.
    tout << "1\\n" << message;
    quitf(_ok, "Message relayed");
}
`;
}

export function phaseGrader(
  source: string,
  phases: { args: string[] }[]
): string {
  // C++ grants an implicit return 0 only to the actual main function. Keep
  // that behavior after renaming the grader entry point for the phase shim.
  const main = /\bmain\s*\([^)]*\)\s*\{/.exec(source);
  if (!main)
    throw new Error('Communication grader needs an ordinary main entry point');
  let depth = 1;
  let quote = '';
  let comment = '';
  let end = main.index + main[0].length;
  for (; end < source.length && depth; end++) {
    const c = source[end],
      next = source[end + 1];
    if (comment === '//') {
      if (c === '\n') comment = '';
      continue;
    }
    if (comment === '/*') {
      if (c === '*' && next === '/') {
        comment = '';
        end++;
      }
      continue;
    }
    if (quote) {
      if (c === '\\') end++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '/' && (next === '/' || next === '*')) {
      comment = '/' + next;
      end++;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  if (depth) throw new Error('Unbalanced communication grader main');
  source = source.slice(0, end - 1) + '\nreturn 0;\n' + source.slice(end - 1);
  const args = phases
    .map(p => `{${['grader', ...p.args].map(cppString).join(',')}}`)
    .join(',');
  return `#define main polyman_original_main
${source}
#undef main
#include <cstdio>
#include <string>
#include <vector>
int main() {
    // Do not read ahead: the original grader may duplicate descriptor 0.
    if (std::setvbuf(stdin, nullptr, _IONBF, 0) != 0) return 2;
    int phase = std::getchar();
    if ((phase != '0' && phase != '1') || std::getchar() != '\\n') return 2;
    std::vector<std::vector<std::string>> phases = {${args}};
    std::vector<char*> args;
    for (auto& s : phases[phase - '0']) args.push_back(&s[0]);
    args.push_back(nullptr);
    return polyman_original_main(int(args.size() - 1), args.data());
}
`;
}

export function replaySolution(
  cases: { input: string; output: string }[]
): string {
  return `#include <iostream>
#include <iterator>
#include <string>
int main() {
    std::string raw((std::istreambuf_iterator<char>(std::cin)), {}), input;
    for (size_t i = 0; i < raw.size(); ++i)
        if (raw[i] != '\\r' || i + 1 == raw.size() || raw[i + 1] != '\\n') input += raw[i];
    ${cases.map(c => `if (input == ${cppString(c.input.replace(/\r\n/g, '\n'))}) { std::cout << ${cppString(c.output)}; return 0; }`).join('\n')}
    return 0;
}
`;
}
