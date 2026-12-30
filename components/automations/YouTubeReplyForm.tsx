"use client";

import { useState } from "react";
import {
  createYouTubeAutomation,
  updateYouTubeAutomation,
} from "@/app/dashboard/automations/actions";
import {
  FormFooter,
  MatchFields,
  useReplySubmit,
  type ReplyFormProps,
} from "@/components/automations/form-parts";
import { ReplyLanguagePicker, useReplyLanguage } from "@/components/automations/ReplyLanguage";
import { ReplyListEditor } from "@/components/automations/ReplyListEditor";
import { TextField } from "@/components/flows/fields";
import { translateReady } from "@/lib/auto-reply/reply-locale";
import type { MatchMode, YouTubeAutomation } from "@/lib/auto-reply/types";
import { useDict } from "@/lib/i18n/I18nProvider";

export function YouTubeReplyForm({ automation, onDone, onCancel }: ReplyFormProps<YouTubeAutomation>) {
  const fullDict = useDict();
  const dict = fullDict.automations;
  const texts = useReplyLanguage().dict.automations;
  const [video, setVideo] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<MatchMode>(automation?.match_mode ?? "contains");
  const [keywords, setKeywords] = useState(automation?.keywords.join(", ") ?? "");
  const [replies, setReplies] = useState(
    automation?.public_reply_templates.join("\n") ?? texts.ytForm.defaultTemplate
  );
  const { error, setError, pending, submit } = useReplySubmit(onDone);

  const save = () => {
    if (!automation && !video.trim()) return setError(dict.ytForm.videoRequired);
    if (mode !== "any" && !keywords.trim()) return setError(dict.errors.keywordRequired);
    if (!replies.trim()) return setError(dict.errors.publicReplyRequired);
    const fields = { keywords, match_mode: mode, public_reply_templates: replies };
    if (automation) {
      submit(updateYouTubeAutomation, { ...fields, automation_id: automation.id }, dict.row.saved);
    } else {
      submit(
        createYouTubeAutomation,
        { ...fields, video_id: video, video_title: title },
        dict.ytForm.createSuccess
      );
    }
  };

  return (
    <div className="space-y-5">
      {automation ? null : (
        <>
          <TextField
            label={dict.ytForm.videoLabel}
            placeholder={dict.ytForm.videoPlaceholder}
            ltr
            value={video}
            onChange={setVideo}
          />
          <TextField
            label={dict.ytForm.labelOptional}
            placeholder={dict.ytForm.labelPlaceholder}
            value={title}
            onChange={setTitle}
          />
        </>
      )}
      <MatchFields
        labels={{
          ...dict.ytForm,
          keywordsPlaceholder: texts.ytForm.keywordsPlaceholder,
          anyHint: dict.ytForm.anyCommentHint,
        }}
        mode={mode}
        onMode={setMode}
        keywords={keywords}
        onKeywords={setKeywords}
      />
      <ReplyLanguagePicker onPick={(locale) => setReplies(translateReady(replies, locale))} />
      <ReplyListEditor
        id="yt_automation_replies"
        value={replies}
        onChange={setReplies}
        disabled={pending}
        ideas={texts.suggestions.ytReply}
        placeholder={texts.ytForm.defaultTemplate}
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
