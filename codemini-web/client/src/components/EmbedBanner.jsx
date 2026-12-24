import { Sources } from "@/components/assistant-ui/elements/sources";
import { useState } from "react";
import { sourceDomain } from "@/components/beautiful-ui/SourceAvatar.jsx";
import { isPublicHttpUrl } from "@/lib/markdown-embeds.js";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";
import "./beautiful-ui/StreamingText.css";

export function EmbedBanner({ items, className, renderActions, children }) {
  const [open, setOpen] = useState(false);
  const links = items?.filter((item) => item?.type !== "image" && isPublicHttpUrl(item?.url)) ?? [];
  return (
    <div className={cn("w-full min-w-0", className)}>
      {links.length ? (
        <Sources
          open={open}
          onOpenChange={setOpen}
          className="max-w-none"
          layout="list"
          renderActions={renderActions}
          label={t(links.length === 1 ? "relatedSourceCountOne" : "relatedSourceCount").replace("{n}", links.length)}
          newTabLabel={t("htmlArtifactOpenWindow")}
          sources={links.map(item => ({
            url: item.url,
            domain: sourceDomain(item.url),
            title: item.title && item.title !== item.url ? item.title : item.siteName || sourceDomain(item.url),
            snippet: item.description,
          }))}
        />
      ) : renderActions(null)}
      {children}
    </div>
  );
}
