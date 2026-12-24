import { useState } from "react";
import { authHeaders } from "../hooks/useGrammarStore";

const TONES = [
  "professional", "executive", "concise", "diplomatic", "formal",
  "affirmative", "friendly", "confident", "empathetic", "persuasive", "casual",
];

interface GeneratePanelProps {
  onInsert: (text: string) => void;
}

// Drafts new text from a short prompt. The result is only inserted into the editor
// when the user clicks "Insert", so nothing they've written is overwritten.
export function GeneratePanel({ onInsert }: GeneratePanelProps) {
  const [prompt, setPrompt] = useState("");
  const [tone, setTone] = useState("professional");
  const [length, setLength] = useState<"short" | "medium" | "long">("medium");
  const [result, setResult] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    if (!prompt.trim() || isGenerating) return;
    setIsGenerating(true);
    setError(null);
    try {
      const response = await fetch("/v1/generate", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ prompt, tone, length }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.message || "Generation failed. Please try again.");
        return;
      }
      setResult(data.text);
    } catch {
      setError("Could not reach ProsePilot. Check your connection and try again.");
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="bg-surface-0 rounded-xl border border-surface-200 p-5 space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-ink-900">Generate from a prompt</h2>
        <p className="text-sm text-ink-500">Describe what you need and ProsePilot will draft it.</p>
      </div>

      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        maxLength={2000}
        rows={4}
        placeholder="e.g. A short email to residents about the pool closing Friday for repairs"
        className="w-full rounded-lg border border-surface-200 p-3 text-sm text-ink-900 focus:outline-none focus:ring-2 focus:ring-brand-500"
        aria-label="Prompt"
      />

      <div className="flex flex-wrap gap-3 items-center">
        <label className="text-sm text-ink-600 flex items-center gap-2">
          Tone
          <select value={tone} onChange={(e) => setTone(e.target.value)} className="rounded-lg border border-surface-200 px-2 py-1.5 text-sm capitalize">
            {TONES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="text-sm text-ink-600 flex items-center gap-2">
          Length
          <select value={length} onChange={(e) => setLength(e.target.value as "short" | "medium" | "long")} className="rounded-lg border border-surface-200 px-2 py-1.5 text-sm capitalize">
            <option value="short">Short</option>
            <option value="medium">Medium</option>
            <option value="long">Long</option>
          </select>
        </label>
        <button
          onClick={generate}
          disabled={!prompt.trim() || isGenerating}
          className="ml-auto px-5 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50"
        >
          {isGenerating ? "Generating…" : "Generate"}
        </button>
      </div>

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      {result && (
        <div className="space-y-3">
          <div className="whitespace-pre-wrap rounded-lg bg-surface-50 border border-surface-200 p-4 text-sm text-ink-900">{result}</div>
          <div className="flex gap-3 justify-end">
            <button onClick={() => navigator.clipboard?.writeText(result)} className="px-4 py-2 rounded-lg border border-surface-200 text-sm text-ink-700">Copy</button>
            <button onClick={() => onInsert(result)} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium">Insert into editor</button>
          </div>
        </div>
      )}
    </div>
  );
}
