"use client";

import { useState, type ReactNode } from "react";
import { MessageCircleReply, Plus } from "lucide-react";
import { ActivityList } from "@/components/automations/ActivityList";
import { EmptyState } from "@/components/automations/EmptyState";
import { FilterChips } from "@/components/automations/FilterChips";
import { NewReplyDialog } from "@/components/automations/ReplyDialog";
import { ReplyRow } from "@/components/automations/ReplyRow";
import { reelUseOf, type ReplyItem } from "@/components/automations/reply-items";
import { ContactsPanel } from "@/components/flows/ContactsPanel";
import { FilesPanel } from "@/components/flows/FilesPanel";
import { LocaleDirection } from "@/components/flows/LocaleDirection";
import { PageTourButton } from "@/components/tour/PageTourButton";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ActivityItem } from "@/lib/auto-reply/activity";
import type { FlowContact, FlowFile } from "@/lib/flows/types";
import { useDict } from "@/lib/i18n/I18nProvider";

const KINDS: ReplyItem["kind"][] = ["comment", "dm", "youtube", "flow"];

export function AutoReplyHome({
  replies,
  activity,
  contacts,
  contactsLimited,
  files,
  notices,
  youtubeNotice,
  diagnostics,
}: {
  replies: ReplyItem[];
  activity: ActivityItem[];
  contacts: FlowContact[];
  contactsLimited: boolean;
  files: FlowFile[];
  /** Connection problems that stop replies from going out. */
  notices: ReactNode;
  youtubeNotice: ReactNode;
  diagnostics: ReactNode;
}) {
  const fullDict = useDict();
  const dict = fullDict.automations;
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<ReplyItem["kind"] | "all">("all");

  const present = KINDS.map((kind) => ({
    value: kind,
    label: dict.home.kinds[kind],
    count: replies.filter((reply) => reply.kind === kind).length,
  })).filter((option) => option.count > 0);
  // Deleting the last one of a kind takes its filter away too.
  const current = present.some((option) => option.value === filter) ? filter : "all";
  const shown = current === "all" ? replies : replies.filter((reply) => reply.kind === current);

  const quickReplies = replies.flatMap((reply) => (reply.kind === "comment" ? [reply.row] : []));
  const reelUse = reelUseOf(
    replies.flatMap((reply) => (reply.kind === "flow" ? [reply.row] : [])),
    quickReplies,
    fullDict
  );

  const newButton = (
    <Button
      type="button"
      size="lg"
      className="px-3.5"
      data-tour="automation-new"
      onClick={() => setCreating(true)}
    >
      <Plus />
      {dict.home.new}
    </Button>
  );

  return (
    <LocaleDirection>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold text-foreground sm:text-3xl">{dict.page.title}</h1>
              <PageTourButton page="automations" />
            </div>
            <p className="text-sm text-muted-foreground">{dict.page.subtitle}</p>
          </div>
          {replies.length > 0 ? newButton : null}
        </div>

        {notices}

        <Tabs defaultValue="replies" className="gap-5">
          <TabsList data-tour="automation-tabs" className="w-fit max-w-full">
            <TabsTrigger value="replies">{dict.home.tabs.replies}</TabsTrigger>
            <TabsTrigger value="activity">{dict.home.tabs.activity}</TabsTrigger>
            <TabsTrigger value="contacts">{dict.home.tabs.contacts}</TabsTrigger>
            <TabsTrigger value="files">{dict.home.tabs.files}</TabsTrigger>
          </TabsList>

          <TabsContent value="replies" className="space-y-4">
            {replies.length === 0 ? (
              <EmptyState icon={MessageCircleReply} title={dict.home.emptyTitle} action={newButton}>
                {dict.home.emptyDesc}
              </EmptyState>
            ) : (
              <>
                {present.length > 1 ? (
                  <FilterChips
                    label={dict.home.filterLabel}
                    value={current}
                    onChange={setFilter}
                    options={[{ value: "all", label: dict.home.all, count: replies.length }, ...present]}
                  />
                ) : null}
                <ul data-tour="automation-cards" className="space-y-2">
                  {shown.map((reply) => (
                    <ReplyRow key={`${reply.kind}:${reply.row.id}`} item={reply} reelUse={reelUse} />
                  ))}
                </ul>
              </>
            )}
          </TabsContent>

          <TabsContent value="activity">
            <div className="space-y-4">
              <ActivityList items={activity} />
              <div>{diagnostics}</div>
            </div>
          </TabsContent>

          <TabsContent value="contacts">
            <ContactsPanel contacts={contacts} limited={contactsLimited} />
          </TabsContent>

          <TabsContent value="files">
            <FilesPanel files={files} />
          </TabsContent>
        </Tabs>

        <NewReplyDialog
          open={creating}
          onOpenChange={setCreating}
          automatedMediaIds={quickReplies.map((reply) => reply.ig_media_id)}
          reelUse={reelUse}
          youtubeNotice={youtubeNotice}
        />
      </div>
    </LocaleDirection>
  );
}
