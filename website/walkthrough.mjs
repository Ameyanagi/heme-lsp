import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Pin the published edit so the captions and chapter times always match it.
export const films = [
  {
    file: "walkthrough.mp4",
    attachment: "https://github.com/user-attachments/assets/d4d3d17e-2153-404c-81a9-867ae37876f7",
    sha256: "107c38ba387427eda39decd1a2a099a47847f72d8eda246ec97223c9d54ba842",
  },
  {
    file: "walkthrough-portrait.mp4",
    attachment: "https://github.com/user-attachments/assets/daac15c8-63a4-4f2c-a3d7-e02cedb2dfab",
    sha256: "4d769ce6137e5469f702f26f950327c5d3b39606d9b95887c534da6dbeb3b00a",
  },
]

export async function walkthroughVideo({ file, attachment, sha256 }, output) {
  const matches = bytes => createHash("sha256").update(bytes).digest("hex") === sha256
  const previous = join(output, file)
  if (existsSync(previous)) {
    const cached = readFileSync(previous)
    if (matches(cached)) return cached
  }

  // GitHub can serve a temporary playback URL instead of the attachment URL.
  // Resolve it at build time and serve the verified MP4 from Pages itself.
  const rendered = await fetch("https://api.github.com/markdown", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "heme-lsp-docs" },
    body: JSON.stringify({ mode: "gfm", context: "Ameyanagi/heme-lsp", text: attachment }),
    signal: AbortSignal.timeout(30000),
  })
  if (!rendered.ok) throw new Error(`GitHub Markdown returned ${rendered.status}`)
  const src = (await rendered.text()).match(/<video\b[^>]*?\ssrc="([^"]+)"/)?.[1]
  if (!src) throw new Error(`GitHub did not render ${file}`)
  const response = await fetch(src.replaceAll("&amp;", "&"), { signal: AbortSignal.timeout(120000) })
  if (!response.ok) throw new Error(`Walkthrough download returned ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!matches(bytes)) throw new Error(`Unexpected digest for ${file}`)
  return bytes
}
