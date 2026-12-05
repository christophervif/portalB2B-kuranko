-- Un solo informe por orden: se borran los anteriores (de pruebas o de antes del cambio), queda el más nuevo
DELETE FROM informes i
 WHERE EXISTS (SELECT 1 FROM informes j WHERE j.orden_id = i.orden_id AND j.id > i.id);
