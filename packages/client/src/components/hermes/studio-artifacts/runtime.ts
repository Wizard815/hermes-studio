// React 18's browser builds, inlined into each artifact's sealed frame so the
// frame fetches nothing (docs/artifacts.md). React 19 ships no such build.
// The package's exports map hides umd/, so the files are named by path.
import react from '../../../../../../node_modules/react/umd/react.production.min.js?raw'
import reactDom from '../../../../../../node_modules/react-dom/umd/react-dom.production.min.js?raw'
import type { PreviewRuntime } from '../../../../../shared/artifact-preview'

export const runtime: PreviewRuntime = { react, reactDom }
