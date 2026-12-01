import React, { useEffect } from 'react';
import { useDeskPet, type UseDeskPetOptions } from '../../hooks/useDeskPet';
import { DeskPet } from '../DeskPet';

interface DeskPetContainerProps extends UseDeskPetOptions {
  externalEnabled: boolean;
  dockCollapsed: boolean;
  onToggleEnabled: () => void;
  onInsertFormula: (formula: string) => void;
  onJumpToFirstError: () => void;
  onFullyExited?: () => void;
}

export const DeskPetContainer: React.FC<DeskPetContainerProps> = ({
  externalEnabled,
  dockCollapsed,
  onToggleEnabled,
  onInsertFormula,
  onJumpToFirstError,
  onFullyExited,
  ...hookOptions
}) => {
  const deskPet = useDeskPet(hookOptions);

  const { isEnabled, isExiting, setIsEnabled } = deskPet;

  useEffect(() => {
    if (isEnabled !== externalEnabled) {
      setIsEnabled(externalEnabled);
    }
  }, [externalEnabled, isEnabled, setIsEnabled]);

  useEffect(() => {
    if (!externalEnabled && !isEnabled && !isExiting) {
      onFullyExited?.();
    }
  }, [externalEnabled, isEnabled, isExiting, onFullyExited]);

  if (!isEnabled && !isExiting) {
    return null;
  }

  return (
    <DeskPet
      {...deskPet}
      dockCollapsed={dockCollapsed}
      onToggleEnabled={onToggleEnabled}
      onInsertFormula={onInsertFormula}
      onJumpToFirstError={onJumpToFirstError}
    />
  );
};

export default DeskPetContainer;
