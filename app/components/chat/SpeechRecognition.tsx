import React from 'react';
import { IconButton } from '~/components/ui/IconButton';
import { classNames } from '~/utils/classNames';

export const SpeechRecognitionButton = ({
  isListening,
  onStart,
  onStop,
  disabled,
  className,
  iconClassName = 'text-xl',
}: {
  isListening: boolean;
  onStart: () => void;
  onStop: () => void;
  disabled: boolean;
  className?: string;
  iconClassName?: string;
}) => {
  return (
    <IconButton
      title={isListening ? 'Stop listening' : 'Start speech recognition'}
      disabled={disabled}
      className={classNames(
        'transition-all',
        {
          'text-bolt-elements-item-contentAccent': isListening,
        },
        className,
      )}
      onClick={isListening ? onStop : onStart}
    >
      {isListening ? (
        <div className={classNames('i-ph:microphone-slash', iconClassName)} />
      ) : (
        <div className={classNames('i-ph:microphone', iconClassName)} />
      )}
    </IconButton>
  );
};
