"use client";

import type { RefObject } from "react";
import { Sparkles } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { insertAtSelection } from "@/lib/auto-reply/suggestion-text";
import { useDict } from "@/lib/i18n/I18nProvider";

/** Ready-made sentences, and emojis when the field's text and element are given. */
export function IdeasMenu({
  ideas,
  onPick,
  emojiTarget,
  disabled,
}: {
  ideas: string[];
  onPick: (idea: string) => void;
  emojiTarget?: {
    ref: RefObject<HTMLTextAreaElement | null>;
    value: string;
    onChange: (value: string) => void;
  };
  disabled?: boolean;
}) {
  const dict = useDict().automations.suggestions;

  const insertEmoji = (emoji: string) => {
    if (!emojiTarget) return;
    const el = emojiTarget.ref.current;
    emojiTarget.onChange(
      insertAtSelection(emojiTarget.value, emoji, el?.selectionStart ?? null, el?.selectionEnd ?? null)
    );
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-accent-brand outline-none transition hover:bg-accent-brand/10 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        <Sparkles className="size-3.5" aria-hidden />
        {dict.open}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
        {emojiTarget ? (
          <>
            <div className="grid grid-cols-6">
              {dict.icons.map((emoji) => (
                <DropdownMenuItem
                  key={emoji}
                  className="justify-center px-0 text-base"
                  onSelect={() => insertEmoji(emoji)}
                >
                  {emoji}
                </DropdownMenuItem>
              ))}
            </div>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {ideas.map((idea) => (
          <DropdownMenuItem key={idea} dir="auto" onSelect={() => onPick(idea)}>
            {idea}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
