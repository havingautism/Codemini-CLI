import { EmptyState } from "@/components/assistant-ui/elements/empty-state";
import { TokenActivity } from "./TokenActivity.jsx";
import { t } from "../../i18n/index.js";

export function HomeEmptyVisual({ children }) {
  return (
    <EmptyState className="codemini-home-empty-stage max-w-none">
      {children ? (
        <div className="codemini-home-empty-caption">{children}</div>
      ) : null}
      <p className="codemini-welcome-description">{t("welcomeDescription")}</p>
      <TokenActivity />
    </EmptyState>
  );
}
