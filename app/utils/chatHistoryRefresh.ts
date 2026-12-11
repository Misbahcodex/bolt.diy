export function shouldPreserveChatMessagesOnRefresh(options: {
  chatChanged: boolean;
  currentMessageCount: number;
  storedMessageCount: number;
  hasAppliedInitialMessages: boolean;
  isStreaming?: boolean;
  isRewind?: boolean;
}): boolean {
  if (options.chatChanged || options.isRewind) {
    return false;
  }

  if (options.isStreaming) {
    return true;
  }

  return options.hasAppliedInitialMessages && options.currentMessageCount > 0;
}
