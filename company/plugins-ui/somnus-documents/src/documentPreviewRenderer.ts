import {renderDocx as renderDocxImplementation,openPdf as openPdfImplementation} from './preview/renderers.mjs';
export type DocxPreviewHandle={dispose():void};
export type PdfPreviewHandle={
 pageCount:number;
 render(canvas:HTMLCanvasElement,page:number,scale:number,signal:AbortSignal):Promise<void>;
 dispose():void;
};
export function renderDocx(container:HTMLElement,bytes:Uint8Array,signal:AbortSignal):Promise<DocxPreviewHandle>{
 return renderDocxImplementation(container,bytes,signal);
}
export function openPdf(bytes:Uint8Array,signal:AbortSignal):Promise<PdfPreviewHandle>{
 return openPdfImplementation(bytes,signal);
}
