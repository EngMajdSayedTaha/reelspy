"use client";

import { useRef, useState } from "react";
import { FileText, Loader2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDict } from "@/lib/i18n/I18nProvider";
import type { FlowFile } from "@/lib/flows/types";
import { uploadFlowFile } from "./upload";

/** Pick files already uploaded, or upload a new one. */
export function FileField({
  label,
  files,
  selected,
  max,
  onChange,
  onUploaded,
}: {
  label: string;
  files: FlowFile[];
  selected: string[];
  max: number;
  onChange: (ids: string[]) => void;
  onUploaded: (file: FlowFile) => void;
}) {
  const { flows: dict, common } = useDict();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const chosen = selected.flatMap((id) => files.find((f) => f.id === id) ?? []);
  const rest = files.filter((f) => !selected.includes(f.id));

  // With room for one file, a new choice replaces the old one.
  const add = (id: string) => onChange(max === 1 ? [id] : [...chosen.map((f) => f.id), id]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    const result = await uploadFlowFile(file, dict.errors);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    onUploaded(result.file);
    add(result.file.id);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium leading-none">{label}</p>
      {chosen.map((file) => (
        <div
          key={file.id}
          className="flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-sm"
        >
          <FileText className="size-4 shrink-0 text-accent-brand" />
          <span dir="auto" className="min-w-0 flex-1 truncate">
            {file.name}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`${common.delete}: ${file.name}`}
            onClick={() => onChange(selected.filter((id) => id !== file.id))}
          >
            <X />
          </Button>
        </div>
      ))}
      {chosen.length < max || max === 1 ? (
        <div className="flex flex-wrap gap-2">
          {rest.length > 0 ? (
            <Select value="" onValueChange={add}>
              <SelectTrigger className="min-w-0 flex-1" aria-label={dict.fields.chooseFile}>
                <SelectValue placeholder={dict.fields.chooseFile} />
              </SelectTrigger>
              <SelectContent>
                {rest.map((file) => (
                  <SelectItem key={file.id} value={file.id}>
                    {file.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
            {uploading ? dict.fields.uploading : dict.fields.upload}
          </Button>
          <input
            ref={inputRef}
            type="file"
            hidden
            aria-label={dict.fields.upload}
            onChange={(e) => upload(e.target.files?.[0])}
          />
        </div>
      ) : null}
    </div>
  );
}
