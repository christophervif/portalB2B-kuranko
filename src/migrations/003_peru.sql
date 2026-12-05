-- Aviante opera en Perú (soles): si la tarifa sigue en el valor de ejemplo anterior, se pasa a uno en soles.
UPDATE ajustes SET valor = '80' WHERE clave = 'tarifa_hora' AND valor = '50000';
