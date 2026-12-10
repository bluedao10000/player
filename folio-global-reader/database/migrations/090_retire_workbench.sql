-- Keep historical decisions and stop mirroring new source reviews into the retired workbench.
DROP TRIGGER IF EXISTS workbench_source_review_changed ON knowledge_source_review_marks;
