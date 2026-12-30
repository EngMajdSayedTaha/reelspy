import { registerFlowFile } from "@/app/dashboard/automations/flows/actions";
import { FLOW_FILES_BUCKET, MAX_FLOW_FILE_BYTES, type FlowFile } from "@/lib/flows/types";
import type { Dict } from "@/lib/i18n/dictionaries";
import { createClient } from "@/lib/supabase/client";

/** Uploads straight from the browser to the user's private folder. */
export async function uploadFlowFile(
  file: File,
  errors: Dict["flows"]["errors"]
): Promise<{ file: FlowFile } | { error: string }> {
  if (file.size > MAX_FLOW_FILE_BYTES) return { error: errors.fileTooBig };
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: errors.unauthorized };
    // Storage keys must be plain ASCII; the real name is kept in flow_files.
    const extension = file.name.match(/\.([A-Za-z0-9]{1,8})$/)?.[0].toLowerCase() ?? "";
    const path = `${user.id}/${crypto.randomUUID()}${extension}`;
    const { error } = await supabase.storage
      .from(FLOW_FILES_BUCKET)
      .upload(path, file, { contentType: file.type || "application/octet-stream" });
    if (error) return { error: errors.uploadFailed };
    return await registerFlowFile(path, file.name);
  } catch {
    return { error: errors.uploadFailed };
  }
}
