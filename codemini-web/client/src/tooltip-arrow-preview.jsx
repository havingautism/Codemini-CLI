import { createRoot } from "react-dom/client";
import "../style.css";
import "./conversation-design.css";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { messageIconButton } from "@/components/assistant-ui/elements/surfaces";

function Preview() {
  return (
    <TooltipProvider>
      <div
        style={{
          minHeight: "100vh",
          background: "var(--bg-primary)",
          color: "var(--text-primary)",
          padding: 48,
          display: "flex",
          flexDirection: "column",
          gap: 80,
        }}
      >
        <div data-preview="actions" style={{ display: "flex", gap: 4 }}>
          <button type="button" className={`${messageIconButton} bg-(--bg-hover) text-(--text-primary)`} data-preview="copy-btn">复</button>
          <button type="button" className={messageIconButton}>叉</button>
          <button type="button" className={messageIconButton}>记</button>
        </div>
        <div data-preview="memory-tip" style={{ paddingTop: 24 }}>
        <Tooltip open>
          <TooltipTrigger asChild>
            <button type="button" style={{ width: 32, height: 32 }}>
              记
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="start"
            sideOffset={6}
            className="w-80 max-w-[calc(100vw-2rem)] p-3 text-left"
          >
            本回合召回 2 条记忆
          </TooltipContent>
        </Tooltip>
        </div>

        <Tooltip open>
          <TooltipTrigger asChild>
            <button type="button" style={{ width: 32, height: 32, marginLeft: 120 }}>
              分
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">分叉</TooltipContent>
        </Tooltip>

        <Tooltip open>
          <TooltipTrigger asChild>
            <button type="button" style={{ width: 32, height: 32, marginLeft: 240 }}>
              上
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">顶部提示</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")).render(<Preview />);
