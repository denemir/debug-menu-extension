# Change Log

All notable changes to the "debug-menu-extension" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

- Browser tab (experimental): record or write steps to carry out in the browser, in the background or in a window
- Save the Redux store and load it again, or change just a part of it, without changes to the app
- Watch the Redux store as a tree, track parts of it, and see what changed

## [0.1.0] - 2026-12-22

First version.

- Debug tab: branch and file details, quick actions, and scripts, aliases and shortcuts grouped by where they come from
- Aliases run in the current terminal, and can be added and edited from the menu
- Servers tab: check whether servers are up
- Pods: see the state of Kubernetes services, read their logs, and redeploy, stop or start them. Works from an imported kubeconfig file, without kubectl
- Options: presets files, environment detection, and a full options window
