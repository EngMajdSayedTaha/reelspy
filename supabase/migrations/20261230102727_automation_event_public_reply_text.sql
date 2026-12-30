-- Which of the automation's public replies was picked for a comment. The next
-- pick reads it to avoid repeating recent replies, and the activity log shows it.
alter table automation_events
  add column if not exists public_reply_text text;
