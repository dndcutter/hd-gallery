import "@excalidraw/excalidraw/index.css"
import { ExcalidrawBoardController, ExcalidrawBoardOptions } from "./excalidraw-board"

;(
  window as unknown as {
    __hdCreateExcalidrawBoard?: (opts: ExcalidrawBoardOptions) => ExcalidrawBoardController
  }
).__hdCreateExcalidrawBoard = (opts: ExcalidrawBoardOptions) => new ExcalidrawBoardController(opts)
