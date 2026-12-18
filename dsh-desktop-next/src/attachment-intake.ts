/** Keep tabular data in the trusted attachment-upload path instead of an @path mention. */
export function attachmentIntakePath<T extends { name: string; size: number }>(file: T, nativePath: (file: T) => string): string {
  // Directory drag entries have no bytes. Preserve their native handling even
  // when a directory happens to have an .xlsx suffix; an empty XLSX is not valid.
  if (/\.csv$/i.test(file.name) || /\.xlsx$/i.test(file.name) && file.size > 0) return ''
  return nativePath(file)
}
