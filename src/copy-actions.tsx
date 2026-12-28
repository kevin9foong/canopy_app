import { CopyButton, CopyMenu, type CopyWay } from "./copy-button";
import { fenced, notionMarkdown, slackHtml } from "./copy-for";
import type { Picture, Size } from "./picture-viewer";

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (data: ArrayBuffer) =>
  data.byteLength >= signature.length &&
  signature.every((byte, at) => new Uint8Array(data)[at] === byte);

/**
 * An image as a PNG, which every app accepts from the clipboard. A PNG file
 * goes as it is. The app may not fetch, so other images are drawn again at
 * their own size.
 */
async function pngOf({ url, data }: Picture, size: Size): Promise<Blob> {
  const type = "image/png";
  if (data && isPng(data)) return new Blob([data], { type });
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(size.width);
  canvas.height = Math.round(size.height);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), type),
  );
}

/** The message box of Slack takes the HTML, and a plain text field the rest. */
const copyForSlack = (markdown: string) =>
  navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([slackHtml(markdown)], { type: "text/html" }),
      "text/plain": new Blob([markdown], { type: "text/plain" }),
    }),
  ]);

/** Each app that takes Markdown in a form of its own. */
export const appCopies = (markdown: string): CopyWay[] => [
  {
    label: "Copy for Slack",
    done: "Copied for Slack",
    copy: () => copyForSlack(markdown),
  },
  {
    label: "Copy for Notion",
    done: "Copied for Notion",
    copy: () => navigator.clipboard.writeText(notionMarkdown(markdown)),
  },
];

/** The ways to copy one picture. */
export function PictureCopy({
  picture,
  size,
}: {
  picture: Picture;
  size: Size | undefined;
}) {
  const { diagram, url } = picture;
  if (!diagram)
    return (
      <CopyButton
        label="Copy image"
        whole
        text={size ? url : ""}
        copy={() =>
          navigator.clipboard.write([
            new ClipboardItem({ "image/png": pngOf(picture, size!) }),
          ])
        }
      />
    );
  return (
    <CopyMenu
      label="Copy source"
      text={diagram.source}
      more="More ways to copy"
      ways={[
        {
          label: "Copy SVG",
          done: "Copied SVG",
          copy: () => navigator.clipboard.writeText(diagram.svg),
        },
        // The apps do not know a bare diagram.
        ...appCopies(fenced(diagram.source, "mermaid")),
      ]}
    />
  );
}
