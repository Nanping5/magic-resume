export interface ResumeModule {
  id: string;
  titleKey: string;
  icon: string;
}

export const STANDARD_MODULES: Record<string, ResumeModule> = {
  skills: { id: "skills", titleKey: "skills", icon: "skills" },
  experience: { id: "experience", titleKey: "experience", icon: "experience" },
  projects: { id: "projects", titleKey: "projects", icon: "projects" },
  education: { id: "education", titleKey: "education", icon: "education" },
  selfEvaluation: { id: "selfEvaluation", titleKey: "selfEvaluation", icon: "selfEvaluation" },
  publications: { id: "publications", titleKey: "publications", icon: "publications" },
  certificates: { id: "certificates", titleKey: "certificates", icon: "certificates" },
};
