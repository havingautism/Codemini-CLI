import { ResourceLibraryDialog } from "@/components/ResourceLibraryDialog.jsx";
import { SkillPanel } from '@/components/SkillPanel.jsx';
import { t } from '../../i18n/index.js';

export function SkillDialog({ open, onOpenChange, projectDirs = [], projectTargets = [] }) {
  return (
    <ResourceLibraryDialog
      className="skill-library"
      open={open}
      onOpenChange={onOpenChange}
      title={t('skills')}
      description={t('skillPanelHint')}
    >
      <SkillPanel projectDirs={projectDirs} projectTargets={projectTargets} />
    </ResourceLibraryDialog>
  );
}
