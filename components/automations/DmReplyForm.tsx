"use client";

import { useRef, useState } from "react";
import { createDmAutomation, updateDmAutomation } from "@/app/dashboard/automations/actions";
import {
  FormFooter,
  MatchFields,
  useReplySubmit,
  type ReplyFormProps,
} from "@/components/automations/form-parts";
import { IdeasMenu } from "@/components/automations/IdeasMenu";
import { ReplyLanguagePicker, useReplyDir, useReplyLanguage } from "@/components/automations/ReplyLanguage";
import { TextField } from "@/components/flows/fields";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { translateReady } from "@/lib/auto-reply/reply-locale";
import type { DmAutomation, MatchMode } from "@/lib/auto-reply/types";
import { useDict } from "@/lib/i18n/I18nProvider";

export function DmReplyForm({ automation, onDone, onCancel }: ReplyFormProps<DmAutomation>) {
  const fullDict = useDict();
  const dict = fullDict.automations;
  const texts = useReplyLanguage().dict.automations;
  const [mode, setMode] = useState<MatchMode>(automation?.match_mode ?? "contains");
  const [keywords, setKeywords] = useState(automation?.keywords.join(", ") ?? "");
  const [message, setMessage] = useState(automation?.reply_message ?? "");
  const [link, setLink] = useState(automation?.reply_link ?? "");
  const messageDir = useReplyDir(message);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const { error, setError, pending, submit } = useReplySubmit(onDone);

  const save = () => {
    if (mode !== "any" && !keywords.trim()) return setError(dict.errors.keywordRequired);
    if (!message.trim()) return setError(dict.errors.replyMessageRequired);
    const fields = { keywords, match_mode: mode, reply_message: message, reply_link: link };
    if (automation) {
      submit(updateDmAutomation, { ...fields, automation_id: automation.id }, dict.row.saved);
    } else {
      submit(createDmAutomation, fields, dict.dmForm.createSuccess);
    }
  };

  return (
    <div className="space-y-5">
      <MatchFields
        labels={{
          ...dict.dmForm,
          keywordsPlaceholder: texts.dmForm.keywordsPlaceholder,
          anyHint: dict.dmForm.anyMessageHint,
        }}
        mode={mode}
        onMode={setMode}
        keywords={keywords}
        onKeywords={setKeywords}
      />
      <ReplyLanguagePicker onPick={(locale) => setMessage(translateReady(message, locale))} />
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="dm_automation_reply">{dict.dmForm.replyMessageLabel}</Label>
          <IdeasMenu
            ideas={texts.suggestions.dmReply}
            onPick={setMessage}
            emojiTarget={{ ref: messageRef, value: message, onChange: setMessage }}
            disabled={pending}
          />
        </div>
        <Textarea
          id="dm_automation_reply"
          ref={messageRef}
          dir={messageDir}
          rows={3}
          placeholder={texts.dmForm.replyMessagePlaceholder}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          disabled={pending}
        />
      </div>
      <TextField
        label={dict.dmForm.linkLabel}
        placeholder={dict.dmForm.linkPlaceholder}
        ltr
        value={link}
        onChange={setLink}
      />
      <FormFooter
        error={error}
        pending={pending}
        submitLabel={automation ? fullDict.common.save : dict.row.create}
        onCancel={onCancel}
        onSubmit={save}
      />
    </div>
  );
}
