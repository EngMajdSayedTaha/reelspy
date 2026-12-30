"use client";

import { FileText, Loader2, Trash2, Upload } from "lucide-react";
import { deleteFlowFile } from "@/app/dashboard/automations/flows/actions";
import { EmptyState } from "@/components/automations/EmptyState";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { FlowFile } from "@/lib/flows/types";
import { useDict } from "@/lib/i18n/I18nProvider";
import { uploadFlowFile } from "./upload";
import { useFlowAction } from "./useFlowAction";

export function FilesPanel({ files }: { files: FlowFile[] }) {
  const dict = useDict().flows;
  const confirm = useConfirm();
  const { run, pending, busy } = useFlowAction();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{dict.files.desc}</p>
        <Button asChild variant="outline" size="lg">
          <label className={pending ? "pointer-events-none opacity-50" : "cursor-pointer"}>
            {busy === "upload" ? <Loader2 className="animate-spin" /> : <Upload />}
            {busy === "upload" ? dict.fields.uploading : dict.fields.upload}
            <input
              type="file"
              className="sr-only"
              disabled={pending}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                run("upload", async () => {
                  const result = await uploadFlowFile(file, dict.errors);
                  return "error" in result ? result : { ok: true };
                });
              }}
            />
          </label>
        </Button>
      </div>
      {files.length === 0 ? (
        <EmptyState icon={FileText}>{dict.files.empty}</EmptyState>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <FileText className="size-4 shrink-0 text-accent-brand" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {file.name}
              </span>
              <span dir="ltr" className="text-xs tabular-nums text-muted-foreground">
                {(file.size_bytes / (1024 * 1024)).toFixed(1)} MB
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${dict.files.delete}: ${file.name}`}
                disabled={pending}
                onClick={async () => {
                  const ok = await confirm({
                    title: dict.files.deleteTitle,
                    description: dict.files.deleteDesc,
                    confirmText: dict.files.delete,
                    destructive: true,
                  });
                  if (ok) run(file.id, () => deleteFlowFile(file.id));
                }}
              >
                <Trash2 className="text-danger" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
