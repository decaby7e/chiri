import ListChevronsDownUp from 'lucide-react/icons/list-chevrons-down-up';
import ListChevronsUpDown from 'lucide-react/icons/list-chevrons-up-down';
import { Tooltip } from '$components/Tooltip';
import type { VisibleTaskGroup } from '$hooks/queries/useVisibleTasks';
import { useCollapseAllToggle } from '$hooks/ui/useCollapseAllToggle';

const disabledButtonClass =
  'flex h-9 w-9 shrink-0 cursor-not-allowed items-center justify-center rounded-lg border border-transparent text-surface-500 outline-hidden dark:text-surface-600';

interface HeaderCollapseAllButtonProps {
  className: string;
  visibleTaskGroups: readonly VisibleTaskGroup[];
}

export const HeaderCollapseAllButton = ({
  className,
  visibleTaskGroups,
}: HeaderCollapseAllButtonProps) => {
  const { canToggle, willCollapse, toggleCollapseAll } = useCollapseAllToggle(visibleTaskGroups);
  const label = willCollapse ? 'Collapse all' : 'Expand all';
  const Icon = willCollapse ? ListChevronsDownUp : ListChevronsUpDown;

  return (
    <Tooltip content={canToggle ? label : 'Nothing to collapse'} position="bottom">
      <button
        type="button"
        onClick={toggleCollapseAll}
        aria-label={label}
        disabled={!canToggle}
        className={canToggle ? className : disabledButtonClass}
      >
        <Icon className="h-4 w-4 shrink-0" />
      </button>
    </Tooltip>
  );
};
