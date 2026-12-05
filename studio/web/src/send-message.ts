import type { createTenantClient } from "@/proxy-client";
import type { ComposerAttachment } from "@/attachments";

/**
 * Sends a message to a session (protocol 12, 15): each attached file is uploaded into the session
 * once (`POST /v1/artifacts?sessionId=`), then the message goes as text, or as text and file
 * parts. `mark` records each upload on its attachment, so a resend after a refusal names the
 * artifacts already uploaded; a failed upload is marked and thrown.
 */
export async function sendMessage(
  sdk: ReturnType<typeof createTenantClient>,
  sessionId: string,
  content: string,
  attachments: readonly ComposerAttachment[],
  mark: (id: string, change: Partial<ComposerAttachment>) => void,
): Promise<void> {
  const files: { artifactId: string; version: number }[] = [];
  for (const attachment of attachments) {
    let uploaded = attachment.uploaded;
    if (!uploaded) {
      try {
        const reply = await sdk.artifacts.upload(attachment.file, {
          name: attachment.file.name,
          sessionId,
          contentType: attachment.file.type || "application/octet-stream",
        });
        uploaded = { artifactId: reply.artifact.artifactId, version: reply.version.version };
        mark(attachment.id, { uploaded, error: undefined });
      } catch (cause) {
        mark(attachment.id, { error: "Upload failed" });
        throw cause;
      }
    } else if (attachment.error) mark(attachment.id, { error: undefined });
    files.push(uploaded);
  }
  const session = sdk.session(sessionId);
  const idempotencyKey = crypto.randomUUID();
  if (files.length === 0) await session.input(content, { idempotencyKey });
  else
    await session.inputParts(
      [
        ...(content.trim() ? [{ type: "text" as const, text: content }] : []),
        ...files.map((file) => ({ type: "file" as const, ...file })),
      ],
      { idempotencyKey },
    );
}
