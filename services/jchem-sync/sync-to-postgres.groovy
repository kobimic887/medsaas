/** Sync stock to Pyxis: Instant JChem 25.3 data tree script.
 *
 * Makes the Postgres table jchem.stock_vials match the open stock table. It only
 * reads Instant JChem. Everything is sent in one transaction: any problem means
 * Postgres keeps its previous stock.
 * Connection settings live in CONFIG, never in this script.
 */
import com.im.commons.progress.*
import chemaxon.formats.MolExporter
import org.postgresql.ds.PGSimpleDataSource

def CONFIG = new File(System.getProperty('user.home'), 'pyxis-jchem-sync.properties')
def STRUCTURE = 'Structure'
def FIELDS = ['VIAL', 'MAIN_BAS', 'CURRENT_NETTO_MG', 'CURRENT_AMOUNT_UM']
def BATCH = 1000

def config = new Properties()
CONFIG.withInputStream { config.load(it) }

def ety = dataTree.rootVertex.entity
def findField = { name ->
    def fld = ety.fields.items.find { it.name == name }
    if (!fld) throw new IllegalStateException("Field not found: ${name}. Nothing was sent.")
    return fld
}
def molField = findField(STRUCTURE)
def fields = FIELDS.collect { findField(it) }

def rs = ety.schema.dataProvider.getDefaultResultSet(dataTree, false, DFEnvironmentRO.DEV_NULL)
def vs = rs.getVertexState(dataTree.rootVertex)
def ids = vs.ids.toList()
// The result set is only what the current query found. Sending part of the table
// would look like vials had disappeared.
def total = ety.schema.dataProvider.getEntityDataProvider(ety).getRowCount(env)
if (ids.isEmpty() || ids.size() != total) {
    throw new IllegalStateException("Showing ${ids.size()} of ${total} rows. Click Show All, then run this again. Nothing was sent.")
}

// DriverManager does not work inside Instant JChem; Chemaxon says to use a DataSource.
def ds = new PGSimpleDataSource()
ds.setURL(config.getProperty('url'))
ds.setUser(config.getProperty('user'))
ds.setPassword(config.getProperty('password'))
ds.setConnectTimeout(10)
ds.setReWriteBatchedInserts(true)

def run = UUID.randomUUID()
def db = ds.getConnection()
try {
    db.setAutoCommit(false)
    def insert = db.prepareStatement('INSERT INTO jchem.staging (run, vial, main_bas, current_netto_mg, current_amount_um, smiles) VALUES (?, ?, ?, ?, ?, ?)')
    ids.collate(BATCH).each { part ->
        def rows = vs.getData(part, DFEnvironmentRO.DEV_NULL)
        part.each { id ->
            def row = rows[id]
            def mol = row[molField.id]
            // Unusable values go as they are: Postgres counts those vials and refuses if there are many.
            def values = fields.collect { fld ->
                def value = row[fld.id]
                return value instanceof Number ? new BigDecimal(value.toString()).toPlainString() : value?.toString()
            }
            insert.setObject(1, run)
            insert.setString(2, values[0])
            insert.setString(3, values[1])
            insert.setString(4, values[2])
            insert.setString(5, values[3])
            insert.setString(6, mol?.native ? MolExporter.exportToFormat(mol.native, 'smiles').toString().trim() : null)
            insert.addBatch()
        }
        insert.executeBatch()
    }
    def apply = db.prepareStatement('SELECT vials, added, changed, removed, rejected FROM jchem.apply_sync(?, ?)')
    apply.setObject(1, run)
    apply.setInt(2, ids.size())
    def result = apply.executeQuery()
    result.next()
    def summary = "Synced ${result.getInt(1)} vials to Postgres: ${result.getInt(2)} added, ${result.getInt(3)} changed, ${result.getInt(4)} removed, ${result.getInt(5)} left out as unusable."
    db.commit()
    println summary
} catch (Throwable problem) {
    db.rollback()
    throw problem
} finally {
    db.close()
}
