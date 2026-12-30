"use client";

import { useRef } from "react";
import { Plus, X } from "lucide-react";
import { IdeasMenu } from "@/components/automations/IdeasMenu";
import { useReplyLanguage } from "@/components/automations/ReplyLanguage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dirForLocale } from "@/lib/i18n/config";
import { useDict } from "@/lib/i18n/I18nProvider";
import {
  MAX_PUBLIC_REPLIES,
  MAX_PUBLIC_REPLY_LENGTH,
  cleanReplies,
} from "@/lib/auto-reply/public-replies";
import { appendLine } from "@/lib/auto-reply/suggestion-text";

type ReplyListEditorProps = {
  id: string;
  /** One reply per line, the same shape the server action parses. */
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Ready-made replies to offer. */
  ideas?: string[];
  placeholder?: string;
};

// One input per public reply, with add/remove. A random one is sent for each
// comment (lib/auto-reply/public-replies.ts).
export function ReplyListEditor({
  id,
  value,
  onChange,
  disabled,
  ideas,
  placeholder,
}: ReplyListEditorProps) {
  const dict = useDict().automations.replyList;
  const { locale, dict: replyDict } = useReplyLanguage();
  const texts = replyDict.automations;
  const listRef = useRef<HTMLDivElement>(null);
  const lines = value.split("\n");
  const count = cleanReplies(lines).length;
  const full = lines.length >= MAX_PUBLIC_REPLIES;

  const focusLine = (index: number) =>
    requestAnimationFrame(() => listRef.current?.querySelectorAll("input")[index]?.focus());

  const replaceLine = (index: number, next: string[]) =>
    onChange([...lines.slice(0, index), ...next, ...lines.slice(index + 1)].join("\n"));

  const addAfter = (index: number) => {
    if (full) return;
    replaceLine(index, [lines[index], ""]);
    focusLine(index + 1);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${id}_0`}>{dict.label}</Label>
        <IdeasMenu
          ideas={ideas ?? texts.suggestions.publicReply}
          onPick={(idea) => onChange(appendLine(value, idea))}
          disabled={disabled || full}
        />
      </div>
      <div ref={listRef} className="space-y-1.5">
        {lines.map((line, index) => (
          <div key={index} className="flex items-center gap-1.5">
            <Input
              id={`${id}_${index}`}
              dir={line ? "auto" : dirForLocale(locale)}
              aria-label={dict.itemAria(index + 1)}
              placeholder={placeholder ?? texts.replyList.placeholder}
              value={line}
              maxLength={MAX_PUBLIC_REPLY_LENGTH}
              disabled={disabled}
              onChange={(e) => replaceLine(index, [e.target.value])}
              onKeyDown={(e) => {
                // isComposing: Enter that confirms an IME word is not "next reply".
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                addAfter(index);
              }}
              onPaste={(e) => {
                // An input drops line breaks, which would fuse a pasted list
                // into one reply. Give each pasted line its own row instead.
                const pasted = cleanReplies(e.clipboardData.getData("text").split(/\r?\n/));
                if (pasted.length < 2) return;
                e.preventDefault();
                replaceLine(index, line.trim() ? [line, ...pasted] : pasted);
              }}
            />
            {lines.length > 1 ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={() => replaceLine(index, [])}
                disabled={disabled}
                aria-label={dict.removeAria(index + 1)}
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-accent-brand"
          onClick={() => addAfter(lines.length - 1)}
          disabled={disabled || full}
        >
          <Plus />
          {dict.add}
        </Button>
        <p className="text-xs text-muted-foreground">
          {count > 1 ? dict.hintMany : dict.hintOne}
          {count > 1 ? ` (${count}/${MAX_PUBLIC_REPLIES})` : ""}
        </p>
      </div>
    </div>
  );
}
