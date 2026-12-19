// Open directly from the user gesture so Chrome grants activeTab for this tab.
chrome.action.onClicked.addListener(async tab => {
  await chrome.sidePanel.open({ windowId: tab.windowId });
  // An already open panel may have been waiting for access to a new tab.
  // A newly created panel performs its own initial load.
  chrome.runtime.sendMessage({ type: 'tab-granted', tabId: tab.id }).catch(() => {});
});
