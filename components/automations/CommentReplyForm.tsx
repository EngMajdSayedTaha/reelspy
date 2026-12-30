"use client";

import { useRef, useState } from "react";
import { createAutomation, updateAutomation } from "@/app/dashboard/automations/actions";
import {
  FormFooter,
  MatchFields,
  useReplySubmit,
  type ReplyFormProps,
} from "@/components/automations/form-parts";
import { IdeasMenu } from "@/components/automations/IdeasMenu";
import { ReelPicker, type PickableReel } from "@/components/automations/ReelPicker";
import { ReplyLanguagePicker, useReplyDir, useReplyLanguage } from "@/components/automations/ReplyLanguage";
import { ReplyListEditor } from "@/components/automations/ReplyListEditor";
import { TextField } from "@/components/flows/fields";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { translateReady } from "@/lib/auto-reply/reply-locale";
import type { MatchMode, ReelAutomation } from "@/lib/auto-reply/types";
import { useDict } from "@/lib/i18n/I18nProvider";

export function CommentReplyForm({
  automation,
  automatedMediaIds,
  onDone,
  onCancel,
}: ReplyFormProps<ReelAutomation> & { automatedMediaIds: string[] }) {
  const fullDict = useDict();
  const dict = fullDict.automations;
  const texts = useReplyLanguage().dict.automations;
  const [reel, setReel] = useState<PickableReel | null>(null);
  const [mode, setMode] = useState<MatchMode>(automation?.match_mode ?? "contains");
  const [keywords, setKeywords] = useState(automation?.keywords.join(", ") ?? "");
  const [replies, setReplies] = useState(
    automation?.public_reply_templates.join("\n") ?? texts.form.defaultTemplate
  );
  const [message, setMessage] = useState(automation?.dm_message ?? "");
  const [link, setLink] = useState(automation?.dm_link ?? "");
  const [followGate, setFollowGate] = useState(automation?.follow_gate ?? false);
  const messageDir = useReplyDir(message);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const { error, setError, pending, submit } = useReplySubmit(onDone);

  const save = () => {
    if (!automation && !reel) return setError(dict.errors.reelRequired);
    if (mode !== "any" && !keywords.trim()) return setError(dict.errors.keywordRequired);
    if (!message.trim()) return setError(dict.errors.dmMessageRequired);

    const fields = {
      keywords,
      match_mode: mode,
      public_reply_templates: replies,
      dm_message: message,
      dm_link: link,
      follow_gate: String(followGate),
    };
    if (automation) {
      submit(updateAutomation, { ...fields, automation_id: automation.id }, dict.row.saved);
    } else if (reel) {
      submit(
        createAutomation,
        {
          ...fields,
          ig_media_id: reel.id,
          media_caption: reel.caption ?? "",
          media_permalink: reel.permalink ?? "",
          media_thumbnail_url: reel.thumbnail_url ?? reel.media_url ?? "",
        },
        dict.form.createSuccess
      );
    }
  };

  return (
    <div className="space-y-5">
      {automation ? null : (
        <ReelPicker taken={automatedMediaIds} value={reel} onChange={setReel} disabled={pending} />
      )}
      <MatchFields
        labels={{
          ...dict.form,
          keywordsPlaceholder: texts.form.keywordsPlaceholder,
          anyHint: dict.form.anyCommentHint,
        }}
        mode={mode}
        onMode={setMode}
        keywords={keywords}
        onKeywords={setKeywords}
      />
      <ReplyLanguagePicker
        onPick={(locale) => {
          setReplies(translateReady(replies, locale));
          setMessage(translateReady(message, locale));
        }}
      />
      <ReplyListEditor id="automation_replies" value={replies} onChange={setReplies} disabled={pending} />
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="automation_dm">{dict.form.dmMessageLabel}</Label>
          <IdeasMenu
            ideas={texts.suggestions.dmMessage}
            onPick={setMessage}
            emojiTarget={{ ref: messageRef, value: message, onChange: setMessage }}
            disabled={pending}
          />
        </div>
        <Textarea
          id="automation_dm"
          ref={messageRef}
          dir={messageDir}
          rows={3}
          placeholder={texts.form.dmMessagePlaceholder}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          disabled={pending}
        />
      </div>
      <TextField
        label={dict.form.linkLabel}
        placeholder={dict.form.linkPlaceholder}
        ltr
        value={link}
        onChange={setLink}
      />
      <div className="flex items-start gap-3 rounded-xl border border-border p-3">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor="automation_follow_gate">{dict.form.followGateLabel}</Label>
          <p className="text-xs text-muted-foreground">{dict.form.followGateHint}</p>
        </div>
        <Switch
          id="automation_follow_gate"
          checked={followGate}
          onCheckedChange={setFollowGate}
          disabled={pending}
        />
      </div>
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
