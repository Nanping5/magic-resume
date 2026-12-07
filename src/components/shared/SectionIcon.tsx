import {
  Award,
  BookOpen,
  Briefcase,
  FileText,
  GraduationCap,
  Layers,
  MessageSquareText,
  Rocket,
  User,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

const ICON_BY_KEY: Record<string, LucideIcon> = {
  // Semantic section keys
  basic: User,
  skills: Zap,
  experience: Briefcase,
  projects: Rocket,
  education: GraduationCap,
  selfEvaluation: MessageSquareText,
  publications: BookOpen,
  certificates: Award,
  custom: Layers,

  // Lucide name aliases (e.g. from AI resume import)
  User,
  user: User,
  Zap,
  Briefcase,
  Rocket,
  GraduationCap,
  MessageSquareText,
  BookOpen,
  Award,
  FileText,
  fileText: FileText,
  Layers,

  // Legacy emoji values persisted in existing resumes
  "👤": User,
  "⚡": Zap,
  "💼": Briefcase,
  "🚀": Rocket,
  "🎓": GraduationCap,
  "💬": MessageSquareText,
  "🏆": Award,
  "➕": Layers,
  "📄": FileText,
  "📝": FileText,
  "📚": BookOpen,
};

function resolveSectionIcon(icon?: string, sectionId?: string): LucideIcon {
  const normalizedIcon = icon?.trim();
  if (normalizedIcon && Object.hasOwn(ICON_BY_KEY, normalizedIcon)) {
    return ICON_BY_KEY[normalizedIcon];
  }
  const normalizedSection = sectionId?.trim();
  if (normalizedSection) {
    if (Object.hasOwn(ICON_BY_KEY, normalizedSection)) {
      return ICON_BY_KEY[normalizedSection];
    }
    if (normalizedSection.startsWith("custom")) {
      return Layers;
    }
  }
  return FileText;
}

interface SectionIconProps {
  icon?: string;
  sectionId?: string;
  className?: string;
}

/** Renders a consistent Lucide icon for resume sections, supporting semantic keys and legacy emoji values. */
export default function SectionIcon({
  icon,
  sectionId,
  className,
}: SectionIconProps) {
  const Icon = resolveSectionIcon(icon, sectionId);
  return (
    <Icon
      className={cn(
        "inline-block h-4 w-4 shrink-0 stroke-[1.8] align-[-0.125em]",
        className,
      )}
      aria-hidden="true"
    />
  );
}
