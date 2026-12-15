declare module 'virtual:document-preview-assets' {
 export const docxWorker:string;
 export const pdfMain:string;
 export const pdfWorker:string;
 export const pdfVersion:string;
 export const assets:Record<string,string>;
}

declare module '*.css' { const css:string; export default css; }
