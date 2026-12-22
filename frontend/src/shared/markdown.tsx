import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { CopyText } from "./ui";
export function safeLink(value?: string) {
  if (!value || !/^https?:\/\//i.test(value)) return;
  try {
    const u = new URL(value);
    if (!u.username && !u.password) return u.href;
  } catch {
    return;
  }
}
export default function Answer({ content }: { content: string }) {
  return (
    <div className="answer">
      <Markdown
        skipHtml
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          input: () => null,
          a: ({ href, children }) =>
            safeLink(href) ? (
              <a
                href={safeLink(href)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          table: ({ children }) => (
            <div
              className="scroll"
              tabIndex={0}
              role="region"
              aria-label="Answer table"
            >
              <table>{children}</table>
            </div>
          ),
          pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
        }}
      >
        {content}
      </Markdown>
      <CopyText text={content} />
    </div>
  );
}
