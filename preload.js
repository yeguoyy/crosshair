'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('crosshairAPI', {
  updates: {
    getState: () => ipcRenderer.invoke('updates:state'),
    check: () => ipcRenderer.invoke('updates:check'),
    markRead: () => ipcRenderer.invoke('updates:read'),
    download: () => ipcRenderer.invoke('updates:download'),
    install: () => ipcRenderer.invoke('updates:install'),
    openReleases: () => ipcRenderer.invoke('updates:releases'),
    onChange: (callback) => {
      ipcRenderer.on('updates:state', (_, state) => callback(state));
    },
    onOpen: (callback) => {
      ipcRenderer.on('updates:open', () => callback());
    },
  },
  getState: () => ipcRenderer.invoke('crosshair:get-state'),
  setActive: (id) => ipcRenderer.invoke('crosshair:set-active', id),
  setSize: (value) => ipcRenderer.invoke('crosshair:set-size', value),
  setOpacity: (value) => ipcRenderer.invoke('crosshair:set-opacity', value),
  setOffset: (offset) => ipcRenderer.invoke('crosshair:set-offset', offset),
  setBlur: (value) => ipcRenderer.invoke('crosshair:set-blur', value),
  setCenter: () => ipcRenderer.invoke('crosshair:set-center'),
  resetCenter: () => ipcRenderer.invoke('crosshair:reset-center'),
  startDrag: () => ipcRenderer.invoke('crosshair:start-drag'),
  dragStart: (x, y) => ipcRenderer.invoke('crosshair:drag-start', x, y),
  dragMove: (dx, dy) => ipcRenderer.invoke('crosshair:drag-move', dx, dy),
  dragConfirm: () => ipcRenderer.invoke('crosshair:drag-confirm'),
  dragCancel: () => ipcRenderer.invoke('crosshair:drag-cancel'),
  setColor: (color) => ipcRenderer.invoke('crosshair:set-color', color),
  getSvgText: (file) => ipcRenderer.invoke('crosshair:get-svg-text', file),
  setVisible: (value) => ipcRenderer.invoke('crosshair:set-visible', value),
  importDialog: () => ipcRenderer.invoke('crosshair:import-dialog'),
  importData: (payload) => ipcRenderer.invoke('crosshair:import-data', payload),
  remove: (id) => ipcRenderer.invoke('crosshair:delete', id),
  listLibrary: () => ipcRenderer.invoke('crosshair:list-library'),
  addFromLibrary: (item) => ipcRenderer.invoke('crosshair:add-from-library', item),
  setLaunchAtStartup: (value) => ipcRenderer.invoke('crosshair:set-launch-at-startup', value),
  setSkipDeleteConfirm: (value) => ipcRenderer.invoke('crosshair:set-skip-delete-confirm', value),
  rename: (id, name) => ipcRenderer.invoke('crosshair:rename', id, name),
  onStateChanged: (callback) => {
    ipcRenderer.on('crosshair:state-changed', (_event, state) => callback(state));
  },
});
