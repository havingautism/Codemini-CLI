import { createElement, forwardRef } from "react";
import {
  IconAlarm,
  IconAdjustmentsHorizontal,
  IconAlertCircleFilled,
  IconAlertTriangleFilled,
  IconArrowRampRight2,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconArticle,
  IconArticleFilled,
  IconBolt,
  IconBoltFilled,
  IconBook,
  IconBookFilled,
  IconBook2,
  IconBrain,
  IconBrandGit,
  IconBrandWindows,
  IconBrandWindowsFilled,
  IconBulb,
  IconBulbFilled,
  IconCamera,
  IconCameraFilled,
  IconChartLine,
  IconCheckFilled,
  IconChevronRightFilled,
  IconCircle,
  IconCircleCheckFilled,
  IconCircleFilled,
  IconCircleX,
  IconCircleXFilled,
  IconCircuitCell,
  IconCoffee,
  IconCommand,
  IconCompass,
  IconDatabaseFilled,
  IconDeviceFloppy,
  IconDeviceFloppyFilled,
  IconDownloadFilled,
  IconExternalLinkFilled,
  IconFileDiffFilled,
  IconFileTextFilled,
  IconFlask,
  IconFlaskFilled,
  IconFolderFilled,
  IconFolderOpenFilled,
  IconGripVertical,
  IconHammer,
  IconHandStop,
  IconHelpCircle,
  IconHelpCircleFilled,
  IconHierarchy2,
  IconHourglass,
  IconHourglassFilled,
  IconInbox,
  IconInfoCircleFilled,
  IconLayoutGrid,
  IconLayoutGridFilled,
  IconLayoutSidebarFilled,
  IconLinkFilled,
  IconList,
  IconListCheck,
  IconLockFilled,
  IconMessage,
  IconMessageCircleFilled,
  IconMinus,
  IconMoodHappy,
  IconMoodHappyFilled,
  IconMoonFilled,
  IconPackage,
  IconPencilFilled,
  IconPhoto,
  IconPhotoFilled,
  IconPlayerPlayFilled,
  IconPlayerStop,
  IconPlayerStopFilled,
  IconPlug,
  IconPlugConnected,
  IconPlusFilled,
  IconRecycle,
  IconSearchFilled,
  IconServer,
  IconSettingsFilled,
  IconSparkle,
  IconSparklesFilled,
  IconStar,
  IconStarFilled,
  IconSunFilled,
  IconTarget,
  IconTool,
  IconTrashFilled,
  IconUserFilled,
  IconWorldFilled,
  IconXFilled,
} from "@tabler/icons-react";
import {
  Archive as ArchiveIcon,
  ArrowDown as ArrowDownIcon,
  ArrowLeft as ArrowLeftIcon,
  ArrowRight as ArrowRightIcon,
  ArrowUp as ArrowUpIcon,
  BookOpen as BookIcon,
  Bug as BugIcon,
  Check as CheckIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleUserRound,
  Clock as ClockIcon,
  CodeXml,
  Copy as CopyIcon,
  Database as DatabaseIcon,
  Download as DownloadIcon,
  Ellipsis,
  EllipsisVertical,
  ExternalLink,
  Eye as EyeIcon,
  FileDiff,
  FileText as FileTextIcon,
  Folder as FolderIcon,
  FolderOpen as FolderOpenIcon,
  GitBranch as GitBranchIcon,
  Globe as GlobeIcon,
  Info as InfoIcon,
  Link as LinkIcon,
  LoaderCircle,
  Lock as LockIcon,
  LockKeyholeOpen,
  Menu as MenuIcon,
  MessageCircle,
  Monitor as MonitorIcon,
  Moon as MoonIcon,
  Network as NetworkIcon,
  PanelLeft,
  Paperclip as PaperclipIcon,
  Pencil as PencilIcon,
  Play as PlayIcon,
  Plus as PlusIcon,
  RefreshCcw,
  RotateCw,
  Search as SearchIcon,
  Settings as SettingsIcon,
  ShieldAlert,
  SkipBack as SkipBackIcon,
  SkipForward as SkipForwardIcon,
  SquareTerminal,
  Sun as SunIcon,
  Terminal as TerminalIcon,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload as UploadIcon,
  User as UserIcon,
  X as XIcon,
} from "lucide-react";

function strokeForWeight(weight) {
  if (weight === "bold") return 2.3;
  if (weight === "light") return 1.35;
  if (weight === "thin") return 1.15;
  return 1.65;
}

function wrap(Outline, Filled) {
  const Icon = forwardRef(function Icon(
    { weight = "regular", size, color, className, ...props },
    ref,
  ) {
    const Comp =
      (weight === "fill" || weight === "duotone") && Filled
        ? Filled
        : Outline;
    return createElement(Comp, {
      ref,
      size,
      color,
      strokeWidth: strokeForWeight(weight),
      className,
      ...props,
    });
  });
  Icon.displayName = Outline.displayName || Outline.name || "Icon";
  return Icon;
}

export const Archive = wrap(ArchiveIcon);
export const ArrowClockwise = wrap(RotateCw);
export const Clock = wrap(ClockIcon);
export const ArrowCounterClockwise = wrap(RefreshCcw);
export const Undo = wrap(Undo2);
export const ArrowDown = wrap(ArrowDownIcon);
export const ArrowLeft = wrap(ArrowLeftIcon);
export const ArrowRight = wrap(ArrowRightIcon);
export const ArrowSquareOut = wrap(ExternalLink, IconExternalLinkFilled);
export const ArrowUp = wrap(ArrowUpIcon);
export const ArrowsClockwise = wrap(RotateCw);
export const ArrowsOutSimple = wrap(IconArrowsMaximize);
export const ArrowsInSimple = wrap(IconArrowsMinimize);
export const Camera = wrap(IconCamera, IconCameraFilled);
export const Article = wrap(IconArticle, IconArticleFilled);
export const BookOpen = wrap(IconBook, IconBookFilled);
export const BookOpenText = wrap(IconBook2);
export const Brain = wrap(IconBrain);
export const Bug = wrap(BugIcon);
export const CaretDown = wrap(ChevronDown);
export const CaretLeft = wrap(ChevronLeft);
export const CaretRight = wrap(ChevronRight, IconChevronRightFilled);
export const CaretUp = wrap(ChevronUp);
export const ChartLine = wrap(IconChartLine);
export const ChatCircle = wrap(MessageCircle, IconMessageCircleFilled);
export const ChatText = wrap(IconMessage);
export const Check = wrap(CheckIcon, IconCheckFilled);
export const CheckCircle = wrap(CircleCheck, IconCircleCheckFilled);
export const Circle = wrap(IconCircle, IconCircleFilled);
export const CircleNotch = wrap(LoaderCircle);
export const Circuitry = wrap(IconCircuitCell);
export const Code = wrap(CodeXml);
export const Coffee = wrap(IconCoffee);
export const Command = wrap(IconCommand);
export const Compass = wrap(IconCompass);
export const Copy = wrap(CopyIcon);
export const CopySimple = wrap(CopyIcon);
export const Database = wrap(DatabaseIcon, IconDatabaseFilled);
export const DotsSixVertical = wrap(IconGripVertical);
export const DotsThree = wrap(Ellipsis);
export const DotsThreeVertical = wrap(EllipsisVertical);
export const Download = wrap(DownloadIcon, IconDownloadFilled);
export const Eye = wrap(EyeIcon);
export const FileText = wrap(FileTextIcon, IconFileTextFilled);
export const Flask = wrap(IconFlask, IconFlaskFilled);
export const FloppyDisk = wrap(IconDeviceFloppy, IconDeviceFloppyFilled);
export const FlowArrow = wrap(IconArrowRampRight2);
export const Folder = wrap(FolderIcon, IconFolderFilled);
export const FolderOpen = wrap(FolderOpenIcon, IconFolderOpenFilled);
export const FolderSimple = wrap(FolderIcon, IconFolderFilled);
export const GearSix = wrap(SettingsIcon, IconSettingsFilled);
export const GitLogo = wrap(IconBrandGit);
export const GitBranch = wrap(GitBranchIcon);
export const GitBranchPlus = forwardRef(function GitBranchPlus(
  { size = 16, color = "currentColor", weight = "regular", className, ...props },
  ref,
) {
  return createElement(
    "svg",
    {
      ref,
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: color,
      strokeWidth: strokeForWeight(weight),
      strokeLinecap: "round",
      strokeLinejoin: "round",
      className,
      "aria-hidden": "true",
      ...props,
    },
    createElement("circle", { cx: 6, cy: 6, r: 2.5 }),
    createElement("circle", { cx: 6, cy: 18, r: 2.5 }),
    createElement("circle", { cx: 18, cy: 15, r: 2.5 }),
    createElement("path", { d: "M6 8.5v7" }),
    createElement("path", { d: "M15.5 15H11a5 5 0 0 1-5-5" }),
    createElement("path", { d: "M18 3.5v6" }),
    createElement("path", { d: "M15 6.5h6" }),
  );
});
export const GitDiff = wrap(FileDiff, IconFileDiffFilled);
export const Globe = wrap(GlobeIcon, IconWorldFilled);
export const GridFour = wrap(IconLayoutGrid, IconLayoutGridFilled);
export const Hammer = wrap(IconHammer);
export const HandPalm = wrap(IconHandStop);
export const HardDrives = wrap(IconServer);
export const Hourglass = wrap(IconHourglass, IconHourglassFilled);
export const ImageSquare = wrap(IconPhoto, IconPhotoFilled);
export const Info = wrap(InfoIcon, IconInfoCircleFilled);
export const Lightbulb = wrap(IconBulb, IconBulbFilled);
export const Lightning = wrap(IconBolt, IconBoltFilled);
export const LinkSimple = wrap(LinkIcon, IconLinkFilled);
export const List = wrap(MenuIcon);
export const ListBullets = wrap(IconList);
export const ListChecks = wrap(IconListCheck);
export const Lock = wrap(LockIcon, IconLockFilled);
export const LockOpen = wrap(LockKeyholeOpen);
export const MagnifyingGlass = wrap(SearchIcon, IconSearchFilled);
export const MaskHappy = wrap(IconMoodHappy, IconMoodHappyFilled);
export const Minus = wrap(IconMinus);
export const Monitor = wrap(MonitorIcon);
export const Moon = wrap(MoonIcon, IconMoonFilled);
export const Network = wrap(NetworkIcon);
export const Notebook = wrap(BookIcon);
export const Package = wrap(IconPackage);
export const Paperclip = wrap(PaperclipIcon);
export const PencilLine = wrap(PencilIcon, IconPencilFilled);
export const PencilSimple = wrap(PencilIcon, IconPencilFilled);
export const Play = wrap(PlayIcon, IconPlayerPlayFilled);
export const Plug = wrap(IconPlug);
export const PlugsConnected = wrap(IconPlugConnected);
export const Plus = wrap(PlusIcon, IconPlusFilled);
export const Question = wrap(IconHelpCircle, IconHelpCircleFilled);
export const Recycle = wrap(IconRecycle);
export const ShieldWarning = wrap(ShieldAlert);
export const SidebarSimple = wrap(PanelLeft, IconLayoutSidebarFilled);
export const SkipBack = wrap(SkipBackIcon);
export const SkipForward = wrap(SkipForwardIcon);
export const SlidersHorizontal = wrap(IconAdjustmentsHorizontal);
export const Sparkle = wrap(IconSparkle, IconSparklesFilled);
export const Star = wrap(IconStar, IconStarFilled);
export const Stop = wrap(IconPlayerStop, IconPlayerStopFilled);
export const Sun = wrap(SunIcon, IconSunFilled);
export const Target = wrap(IconTarget);
export const Terminal = wrap(TerminalIcon);
export const TerminalWindow = wrap(SquareTerminal);
export const Trash = wrap(Trash2, IconTrashFilled);
export const Tray = wrap(IconInbox);
export const TreeStructure = wrap(IconHierarchy2);
export const UploadSimple = wrap(UploadIcon);
export const User = wrap(UserIcon, IconUserFilled);
export const UserCircle = wrap(CircleUserRound);
export const Warning = wrap(TriangleAlert, IconAlertTriangleFilled);
export const WarningCircle = wrap(CircleAlert, IconAlertCircleFilled);
export const WindowsLogo = wrap(IconBrandWindows, IconBrandWindowsFilled);
export const Wrench = wrap(IconTool);
export const X = wrap(XIcon, IconXFilled);
export const XCircle = wrap(IconCircleX, IconCircleXFilled);
export const Alarm = wrap(IconAlarm);
