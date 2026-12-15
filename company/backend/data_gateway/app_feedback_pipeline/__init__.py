"""Server-owned, independently persisted App feedback ingestion and analysis."""
from .store import PipelineStore, PipelineError
__all__=['PipelineStore','PipelineError']
