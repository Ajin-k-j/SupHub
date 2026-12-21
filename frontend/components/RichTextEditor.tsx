"use client";

import DOMPurify from "dompurify";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bold, Code, Image as ImageIcon, Italic, List, ListOrdered, Table } from "lucide-react";

const MAX_RECOMMENDED_IMAGE_BYTES = 200 * 1024; // ~200 KB

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: string;
}

export function RichContent({ html, className = "" }: { html: string; className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  const sanitizedHtml = useMemo(() => {
    if (!html || typeof window === "undefined") return html;
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ["target", "style"],
    });
  }, [html]);

  if (!html) return <span className="text-slate-400 italic">No content.</span>;
  const looksLikeHtml = /<[a-z][\s\S]*>/i.test(html);
  if (!looksLikeHtml) {
    const lines = html
      .replace(/\r\n/g, "\n")
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    return (
      <div className={`space-y-2 leading-relaxed break-words [overflow-wrap:anywhere] text-slate-800 ${className}`}>
        {lines.map((line, idx) => (
          <p key={idx} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {line}
          </p>
        ))}
      </div>
    );
  }
  return (
    <div
      ref={containerRef}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.tagName === "PRE" || target.closest("pre")) {
          const pre = target.tagName === "PRE" ? target : target.closest("pre");
          if (pre?.textContent) {
            navigator.clipboard?.writeText(pre.textContent).catch(() => {});
          }
        }
      }}
      className={`prose prose-sm max-w-none leading-relaxed space-y-3 break-words [overflow-wrap:anywhere] overflow-x-auto [&_h3]:text-sm [&_h3]:font-bold [&_h3]:text-slate-900 [&_h3]:mt-4 [&_h3]:mb-1.5 [&_p]:leading-relaxed [&_p]:my-2 [&_li]:leading-relaxed [&_li]:my-1 [&_table]:border-collapse [&_table]:w-full [&_td]:border [&_td]:border-slate-300 [&_td]:p-1.5 [&_th]:border [&_th]:border-slate-300 [&_th]:bg-slate-100 [&_th]:p-1.5 [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:font-mono [&_pre]:text-xs [&_pre]:overflow-x-auto [&_pre]:select-all [&_pre]:cursor-pointer [&_img]:max-h-64 [&_img]:rounded-lg [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 ${className}`}
      title="Click any code block to copy"
      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
    />
  );
}

export default function RichTextEditor({
  value,
  onChange,
  placeholder = "Enter rich text, code blocks, tables, or paste images...",
  minHeight = "100px",
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const [imageWarning, setImageWarning] = useState<string | null>(null);

  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== value) {
      editorRef.current.innerHTML = value || "";
    }
  }, [value]);

  const exec = (cmd: string, val?: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, val);
    if (editorRef.current) onChange(editorRef.current.innerHTML);
  };

  const insertTable = () => {
    const html =
      `<table style="border-collapse:collapse;width:100%;margin:6px 0;">` +
      `<thead><tr><th style="border:1px solid #cbd5e1;padding:4px 8px;background:#f1f5f9;">Column 1</th><th style="border:1px solid #cbd5e1;padding:4px 8px;background:#f1f5f9;">Column 2</th></tr></thead>` +
      `<tbody><tr><td style="border:1px solid #cbd5e1;padding:4px 8px;">Value 1</td><td style="border:1px solid #cbd5e1;padding:4px 8px;">Value 2</td></tr></tbody>` +
      `</table><p><br/></p>`;
    exec("insertHTML", html);
  };

  const insertCodeBlock = () => {
    const html = `<pre style="background:#0f172a;color:#f1f5f9;padding:10px 12px;border-radius:8px;font-family:monospace;font-size:12px;overflow-x:auto;margin:6px 0;"><code>// paste or type code here</code></pre><p><br/></p>`;
    exec("insertHTML", html);
  };

  const insertImageFile = (file: File, altText: string) => {
    if (file.size > MAX_RECOMMENDED_IMAGE_BYTES) {
      const kb = Math.round(file.size / 1024);
      setImageWarning(
        `Large image (${kb} KB) attached. Inline images >200 KB increase storage size (AI Copilot automatically strips image data before LLM calls).`
      );
    } else {
      setImageWarning(null);
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        exec("insertHTML", `<img src="${reader.result}" alt="${altText}" style="max-width:100%;border-radius:6px;margin:4px 0;" />`);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    insertImageFile(file, "uploaded");
    e.target.value = "";
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (!file) continue;
        insertImageFile(file, "pasted");
        return;
      }
    }
  };

  return (
    <div className="rounded-xl border border-slate-300 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-blue-500">
      <div className="flex flex-wrap items-center gap-1 px-2.5 py-1.5 bg-slate-50 border-b border-slate-200 text-slate-600">
        <button type="button" onClick={() => exec("bold")} title="Bold" aria-label="Bold" className="p-1 rounded hover:bg-slate-200">
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => exec("italic")} title="Italic" aria-label="Italic" className="p-1 rounded hover:bg-slate-200">
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => exec("insertUnorderedList")} title="Bullet List" aria-label="Bullet List" className="p-1 rounded hover:bg-slate-200">
          <List className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => exec("insertOrderedList")} title="Numbered List" aria-label="Numbered List" className="p-1 rounded hover:bg-slate-200">
          <ListOrdered className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={insertCodeBlock} title="Insert Code Block" className="p-1 rounded hover:bg-slate-200 flex items-center gap-1 text-[11px] font-medium">
          <Code className="w-3.5 h-3.5" /> Code
        </button>
        <button type="button" onClick={insertTable} title="Insert Table" className="p-1 rounded hover:bg-slate-200 flex items-center gap-1 text-[11px] font-medium">
          <Table className="w-3.5 h-3.5" /> Table
        </button>
        <label title="Insert Image" className="cursor-pointer p-1 rounded hover:bg-slate-200 flex items-center gap-1 text-[11px] font-medium">
          <ImageIcon className="w-3.5 h-3.5" /> Image
          <input type="file" accept="image/*" onChange={handleImageFile} className="hidden" />
        </label>
      </div>
      {imageWarning && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-amber-50 border-b border-amber-200 text-[11px] text-amber-800">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
            {imageWarning}
          </span>
          <button
            type="button"
            onClick={() => setImageWarning(null)}
            className="text-amber-700 hover:underline font-semibold shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
      <div
        ref={editorRef}
        contentEditable
        onInput={() => {
          if (editorRef.current) onChange(editorRef.current.innerHTML);
        }}
        onPaste={handlePaste}
        data-placeholder={placeholder}
        style={{ minHeight }}
        className="p-3 text-xs text-slate-900 outline-none overflow-y-auto max-h-72 [&_table]:border-collapse [&_table]:w-full [&_td]:border [&_td]:border-slate-300 [&_td]:p-1.5 [&_th]:border [&_th]:border-slate-300 [&_th]:p-1.5 [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:p-2.5 [&_pre]:rounded-lg [&_pre]:font-mono [&_pre]:text-xs [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 empty:before:content-[attr(data-placeholder)] empty:before:text-slate-400"
      />
    </div>
  );
}
